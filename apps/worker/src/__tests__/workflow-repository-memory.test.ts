import { describe, expect, it } from 'vitest';
import type { Pool, QueryResultRow } from 'pg';
import type { WorkflowAuditReport } from '@fanxiaoshuo/shared';
import type { ParsedLedgerUpdate } from '@fanxiaoshuo/agents';
import { createPgWorkflowStore, type WorkflowStore } from '../db/workflow-repository.js';

/**
 * Change 8 PG 仓储单测：`audit_report_json`、`story_ledger_entries` 与 `chapter_summaries.embedding`。
 *
 * 表名 / 列名必须与 Server Drizzle 迁移 `0007_*.sql` 逐列对齐（Wave 4 跨包缝隙审计重点）。
 */

const RUN_ID = '11111111-1111-4111-8111-111111111111';
const BOOK_ID = '22222222-2222-4222-8222-222222222222';
const CHAPTER_ID = '33333333-3333-4333-8333-333333333333';
const STEP_ID = '44444444-4444-4444-8444-444444444444';
const LEDGER_ENTRY_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

interface SqlCall {
  readonly text: string;
  readonly values: readonly unknown[];
}

function normalizeSql(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function createFakePool(
  handler: (sql: string, values: readonly unknown[]) => readonly QueryResultRow[],
): { readonly pool: Pool; readonly calls: SqlCall[] } {
  const calls: SqlCall[] = [];
  const query = async (text: string, values: unknown[] = []): Promise<{ rows: QueryResultRow[] }> => {
    calls.push({ text, values });
    return { rows: [...handler(normalizeSql(text), values)] };
  };
  const client = { query, release: () => undefined };
  return {
    pool: { query, connect: async () => client } as unknown as Pool,
    calls,
  };
}

/** 五维深度审校报告（`workflowAuditReportSchema` 100% 通过）。 */
const AUDIT_REPORT_FIXTURE: WorkflowAuditReport = {
  overallScore: 86,
  passed: true,
  dimensions: {
    consistency: 90,
    pacing: 84,
    characterVoice: 88,
    hookStrength: 82,
    proseQuality: 86,
  },
  summary: '四阶质检通过',
  issues: ['第 2 段信息密度略低'],
  ledgerUpdatesCount: 2,
};

/** 批次行（`workflow_runs` JOIN `books.title`）。 */
const RUN_ROW = {
  id: RUN_ID,
  book_id: BOOK_ID,
  book_title: '测试之书',
  mode: 'full_pipeline',
  status: 'running',
  config_json: {},
  template: 'deep_audit',
  blueprint_approved: false,
  approved_at: null,
  total_steps: 1,
  completed_steps: 1,
  failed_steps: 0,
  max_cost_usd: '5.000000',
  spent_cost_usd: '0.010000',
  total_input_tokens: 100,
  total_output_tokens: 200,
  pause_requested: false,
  cancel_requested: false,
  pause_reason: null,
  error_code: null,
  error_message: null,
  started_at: null,
  finished_at: null,
};

const STEP_ROW = {  id: STEP_ID,
  run_id: RUN_ID,
  chapter_id: CHAPTER_ID,
  step_index: 0,
  chapter_title_snapshot: '第1章 初入江湖',
  status: 'completed',
  stage: 'done',
  rework_count: 1,
  critic_score: 86,
  backup_revision_id: null,
  blueprint_json: null,
  deslop_report_json: null,
  audit_report_json: AUDIT_REPORT_FIXTURE,
};

const TOTALS_ROW = {  status: 'running',
  total_steps: 1,
  completed_steps: 1,
  failed_steps: 0,
  spent_cost_usd: '0.010000',
  max_cost_usd: '5.000000',
  total_input_tokens: 100,
  total_output_tokens: 200,
};

/** PG 实现必须实现账本 upsert（可选方法在接口层是为了兼容内存 Fake）。 */
function ledgerWriter(store: WorkflowStore) {
  const writer = store.upsertStoryLedgerEntries;
  if (writer === undefined) {
    throw new Error('PG Store 必须实现 upsertStoryLedgerEntries');
  }
  return writer.bind(store);
}

/** PG 实现必须实现摘要向量刷新。 */
function embeddingWriter(store: WorkflowStore) {
  const writer = store.updateChapterSummaryEmbedding;
  if (writer === undefined) {
    throw new Error('PG Store 必须实现 updateChapterSummaryEmbedding');
  }
  return writer.bind(store);
}

describe('createPgWorkflowStore（Change 8 记忆层）', () => {
  it('loadRunWithSteps：解析 audit_report_json 为 auditReport', async () => {
    const { pool } = createFakePool((sql) => {
      if (sql.includes('FROM workflow_runs r')) return [RUN_ROW];
      if (sql.includes('FROM workflow_steps WHERE run_id')) return [STEP_ROW];
      return [];
    });
    const store = createPgWorkflowStore(pool);

    const loaded = await store.loadRunWithSteps(RUN_ID);

    expect(loaded?.steps[0]?.auditReport).toEqual(AUDIT_REPORT_FIXTURE);
  });

  it('loadRunWithSteps：audit_report_json 为脏数据 / 缺失时降级为 null', async () => {
    const cases: readonly (readonly QueryResultRow[])[] = [
      [{ ...STEP_ROW, audit_report_json: '{not-json' }],
      [{ ...STEP_ROW, audit_report_json: '"不是审校报告"' }],
      [{ ...STEP_ROW, audit_report_json: { dimensions: { consistency: 90 } } }],
      [{ ...STEP_ROW, audit_report_json: null }],
    ];

    for (const rows of cases) {
      const { pool } = createFakePool((sql) => {
        if (sql.includes('FROM workflow_runs r')) return [RUN_ROW];
        if (sql.includes('FROM workflow_steps WHERE run_id')) return rows;
        return [];
      });
      const store = createPgWorkflowStore(pool);

      const loaded = await store.loadRunWithSteps(RUN_ID);

      expect(loaded?.steps[0]?.auditReport).toBeNull();
    }
  });

  it('markStepCompleted：audit_report_json 以 $14::jsonb 落盘', async () => {
    const { pool, calls } = createFakePool((sql) => {
      if (sql.startsWith('UPDATE workflow_runs SET completed_steps = ( SELECT count(*)')) {
        return [TOTALS_ROW];
      }
      return [];
    });
    const store = createPgWorkflowStore(pool);

    await store.markStepCompleted(RUN_ID, STEP_ID, {
      reworkCount: 1,
      criticScore: 86,
      criticPassed: true,
      criticSummary: '四阶质检通过',
      criticIssues: [],
      outputWordCount: 2600,
      inputTokens: 300,
      outputTokens: 600,
      estimatedCostUsd: 0.02,
      backupRevisionId: null,
      auditReport: AUDIT_REPORT_FIXTURE,
    });

    const stepCall = calls.find((call) =>
      normalizeSql(call.text).startsWith("UPDATE workflow_steps SET status = 'completed'"),
    );
    expect(stepCall?.text).toContain('audit_report_json = $14::jsonb');
    expect(stepCall?.values.at(-1)).toBe(JSON.stringify(AUDIT_REPORT_FIXTURE));
  });

  it('loadChapterContextData：并行装载 story_ledger_entries，脏枚举值安全过滤', async () => {
    const { pool, calls } = createFakePool((sql) => {
      if (sql.startsWith('SELECT title, genre, synopsis, target_chapter_words FROM books')) {
        return [{ title: '测试之书', genre: '玄幻', synopsis: '简介', target_chapter_words: 3000 }];
      }
      if (sql.startsWith('SELECT id, title, volume_id')) {
        return [
          {
            id: CHAPTER_ID,
            title: '第1章 初入江湖',
            volume_id: null,
            sort_order: 0,
            content_text: '',
            status: 'outline',
          },
        ];
      }
      if (sql.startsWith('SELECT id, entry_type, entity_name')) {
        return [
          {
            id: LEDGER_ENTRY_ID,
            entry_type: 'foreshadowing',
            entity_name: '神秘令牌来历',
            status: 'planted',
            summary: '令牌来历未揭晓',
            evidence: '令牌在火中不化',
            last_chapter_title: '第1章 初入江湖',
          },
          {
            id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
            entry_type: 'character_state',
            entity_name: '主角',
            status: 'active',
            summary: '轻伤',
            evidence: '按住伤口',
            last_chapter_title: '第1章 初入江湖',
          },
          // 脏枚举值：未知条目类型 / 未知状态 / 空实体名 —— 必须被安全过滤
          {
            id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
            entry_type: 'unknown_type',
            entity_name: '脏条目',
            status: 'active',
            summary: '',
            evidence: '',
            last_chapter_title: '',
          },
          {
            id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
            entry_type: 'foreshadowing',
            entity_name: '脏状态',
            status: 'unknown_status',
            summary: '',
            evidence: '',
            last_chapter_title: '',
          },
          {
            id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
            entry_type: 'world_event',
            entity_name: '   ',
            status: 'resolved',
            summary: '',
            evidence: '',
            last_chapter_title: '',
          },
        ];
      }
      return [];
    });
    const store = createPgWorkflowStore(pool);

    const context = await store.loadChapterContextData(BOOK_ID, CHAPTER_ID);

    expect(context.storyLedger).toEqual([
      {
        id: LEDGER_ENTRY_ID,
        entryType: 'foreshadowing',
        entityName: '神秘令牌来历',
        status: 'planted',
        summary: '令牌来历未揭晓',
        evidence: '令牌在火中不化',
        lastChapterTitle: '第1章 初入江湖',
      },
      {
        id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        entryType: 'character_state',
        entityName: '主角',
        status: 'active',
        summary: '轻伤',
        evidence: '按住伤口',
        lastChapterTitle: '第1章 初入江湖',
      },
    ]);

    const ledgerCall = calls.find((call) =>
      normalizeSql(call.text).startsWith('SELECT id, entry_type, entity_name'),
    );
    const ledgerSql = normalizeSql(ledgerCall?.text ?? '');
    expect(ledgerSql).toContain('FROM story_ledger_entries');
    expect(ledgerSql).toContain('WHERE book_id = $1::uuid');
    expect(ledgerSql).toContain('ORDER BY updated_at DESC, entity_name ASC');
    expect(ledgerCall?.values).toEqual([BOOK_ID]);
  });

  it('loadChapterContextData：章节摘要 embedding 映射到 recentSummaries', async () => {
    const { pool } = createFakePool((sql) => {
      if (sql.startsWith('SELECT title, genre, synopsis, target_chapter_words FROM books')) {
        return [{ title: '测试之书', genre: '', synopsis: '', target_chapter_words: 3000 }];
      }
      if (sql.startsWith('SELECT id, title, volume_id')) {
        return [
          {
            id: 'ch1',
            title: '第1章',
            volume_id: null,
            sort_order: 0,
            content_text: '',
            status: 'draft',
          },
          {
            id: 'ch2',
            title: '第2章',
            volume_id: null,
            sort_order: 1,
            content_text: '',
            status: 'outline',
          },
        ];
      }
      if (sql.startsWith('SELECT chapter_id, outline, summary')) {
        return [
          { chapter_id: 'ch1', outline: '', summary: '摘要1', key_events: [], embedding: '[0.25,0.5,0.75]' },
          { chapter_id: 'ch2', outline: '', summary: '', key_events: [], embedding: null },
        ];
      }
      return [];
    });
    const store = createPgWorkflowStore(pool);

    const context = await store.loadChapterContextData(BOOK_ID, 'ch2');

    expect(context.recentSummaries).toEqual([
      { chapterTitle: '第1章', summary: '摘要1', keyEvents: [], embedding: [0.25, 0.5, 0.75] },
    ]);
  });

  it('upsertStoryLedgerEntries：单事务幂等 upsert，source 固定为 ai', async () => {
    const { pool, calls } = createFakePool((sql) => {
      if (sql.startsWith('INSERT INTO story_ledger_entries')) return [{ id: LEDGER_ENTRY_ID }];
      return [];
    });
    const store = createPgWorkflowStore(pool);

    const updates: ParsedLedgerUpdate[] = [
      {
        entryType: 'foreshadowing',
        entityName: '神秘令牌来历',
        status: 'progressed',
        summary: '令牌首次异动',
        evidence: '令牌自行发热',
      },
      {
        entryType: 'character_state',
        entityName: '主角',
        status: 'active',
        summary: '掌握令牌线索',
        evidence: '主角决定夜访古庙',
      },
    ];

    const written = await ledgerWriter(store)(
      BOOK_ID,
      CHAPTER_ID,
      '第1章 初入江湖',
      updates,
    );

    expect(written).toBe(2);

    const normalized = calls.map((call) => normalizeSql(call.text));
    expect(normalized[0]).toBe('BEGIN');
    expect(normalized.at(-1)).toBe('COMMIT');

    const insertCalls = calls.filter((call) =>
      normalizeSql(call.text).startsWith('INSERT INTO story_ledger_entries'),
    );
    expect(insertCalls).toHaveLength(2);

    const sql = normalizeSql(insertCalls[0]?.text ?? '');
    expect(sql).toContain('ON CONFLICT (book_id, entry_type, entity_name) DO UPDATE');
    expect(sql).toContain("source = 'ai'");
    expect(sql).toContain('last_chapter_id = EXCLUDED.last_chapter_id');
    expect(sql).toContain('last_chapter_title = EXCLUDED.last_chapter_title');
    expect(sql).toContain('updated_at = now()');
    expect(insertCalls[0]?.values).toEqual([
      BOOK_ID,
      'foreshadowing',
      '神秘令牌来历',
      'progressed',
      '令牌首次异动',
      '令牌自行发热',
      CHAPTER_ID,
      '第1章 初入江湖',
    ]);
  });

  it('upsertStoryLedgerEntries：同键重复增量去重（后写优先）且空增量不发 SQL', async () => {
    const { pool, calls } = createFakePool((sql) => {
      if (sql.startsWith('INSERT INTO story_ledger_entries')) return [{ id: LEDGER_ENTRY_ID }];
      return [];
    });
    const store = createPgWorkflowStore(pool);

    const written = await ledgerWriter(store)(BOOK_ID, CHAPTER_ID, '第1章', [
      {
        entryType: 'foreshadowing',
        entityName: '神秘令牌来历',
        status: 'planted',
        summary: '旧状态',
        evidence: '',
      },
      {
        entryType: 'foreshadowing',
        entityName: '神秘令牌来历',
        status: 'resolved',
        summary: '新状态',
        evidence: '真相揭晓',
      },
    ]);

    expect(written).toBe(1);
    const insertCalls = calls.filter((call) =>
      normalizeSql(call.text).startsWith('INSERT INTO story_ledger_entries'),
    );
    expect(insertCalls).toHaveLength(1);
    expect(insertCalls[0]?.values[3]).toBe('resolved');

    const emptyCallsBefore = calls.length;
    await expect(
      ledgerWriter(store)(BOOK_ID, CHAPTER_ID, '第1章', []),
    ).resolves.toBe(0);
    expect(calls).toHaveLength(emptyCallsBefore);
  });

  it('updateChapterSummaryEmbedding：向量序列化为 [v1,v2,...] 并写模型引用', async () => {
    const { pool, calls } = createFakePool(() => []);
    const store = createPgWorkflowStore(pool);

    await embeddingWriter(store)(CHAPTER_ID, [0.1, 0.25, -0.5], 'p/m');

    expect(calls).toHaveLength(1);
    const sql = normalizeSql(calls[0]?.text ?? '');
    expect(sql).toContain('UPDATE chapter_summaries');
    expect(sql).toContain('embedding = $2::vector');
    expect(sql).toContain('embedding_model_ref = $3');
    expect(sql).toContain('updated_at = now()');
    expect(sql).toContain('WHERE chapter_id = $1::uuid');
    expect(calls[0]?.values).toEqual([CHAPTER_ID, '[0.1,0.25,-0.5]', 'p/m']);
  });

  it('updateChapterSummaryEmbedding：空向量 / 空模型引用直接跳过（不写脏数据）', async () => {
    const { pool, calls } = createFakePool(() => []);
    const store = createPgWorkflowStore(pool);

    await embeddingWriter(store)(CHAPTER_ID, [], 'p/m');
    await embeddingWriter(store)(CHAPTER_ID, [0.1], '   ');

    expect(calls).toHaveLength(0);
  });
});
