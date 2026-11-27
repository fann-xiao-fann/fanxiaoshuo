import { describe, expect, it } from 'vitest';
import { workflowAuditReportSchema } from '@fanxiaoshuo/shared';
import {
  buildChapterEditorPrompts,
  buildDeepAuditCriticPrompts,
  buildLedgerReconcilePrompts,
  parseDeepAuditReview,
  parseLedgerReconciliation,
  type ContextStoryLedgerInput,
} from '../index.js';

/**
 * Change 8 · `deep_audit` 提示词与容错解析器单测：
 * 覆盖编辑精修 / 五维审校 / 账本校准三组 Prompt，以及两个「绝不抛异常」的解析器。
 */

const BOOK_TITLE = '剑起青云';
const CHAPTER_TITLE = '第3章 青石镇伏击';
const CONTENT_TEXT = '沈砚缓缓抬头，断剑在鞘中轻轻震颤。';

const STORY_LEDGER: readonly ContextStoryLedgerInput[] = [
  {
    id: '11111111-1111-4111-8111-111111111111',
    entryType: 'character_state',
    entityName: '沈砚',
    status: 'progressed',
    summary: '断剑认主后剑意初显，但旧伤未愈。',
    evidence: '断剑在鞘中轻轻震颤。',
    lastChapterTitle: '第2章 断剑',
  },
  {
    id: '22222222-2222-4222-8222-222222222222',
    entryType: 'foreshadowing',
    entityName: '青石镇伏击',
    status: 'planted',
    summary: '幕后主使尚未现身。',
  },
  {
    id: '33333333-3333-4333-8333-333333333333',
    entryType: 'world_event',
    entityName: '青云宗大比',
    status: 'resolved',
    summary: '本届大比已结束。',
  },
];

describe('buildChapterEditorPrompts', () => {
  it('系统提示词包含 writer 角色边界与「严禁删减篇幅」纪律', () => {
    const { system, prompt } = buildChapterEditorPrompts({
      bookTitle: BOOK_TITLE,
      chapterTitle: CHAPTER_TITLE,
      contentText: CONTENT_TEXT,
      outline: '沈砚在青石镇遭遇伏击，断剑初鸣。',
      storyLedger: STORY_LEDGER,
      platformFlavor: 'fanqie',
      instruction: '对白更干脆一些。',
    });

    expect(system).toContain('执笔写手');
    expect(system).toContain('编辑精修');
    expect(system).toContain('严禁删减剧情段落');
    expect(system).toContain('剧情事实、人物关系、时间线');

    expect(prompt).toContain(BOOK_TITLE);
    expect(prompt).toContain(CHAPTER_TITLE);
    expect(prompt).toContain('沈砚在青石镇遭遇伏击');
    expect(prompt).toContain('人物状态与伏笔账本');
    expect(prompt).toContain('沈砚（progressed）');
    expect(prompt).toContain('伏笔线索');
    expect(prompt).toContain('番茄');
    expect(prompt).toContain('对白更干脆一些。');
    expect(prompt).toContain(CONTENT_TEXT);
  });

  it('未提供账本时给出占位说明（不抛异常）', () => {
    const { prompt } = buildChapterEditorPrompts({
      bookTitle: BOOK_TITLE,
      chapterTitle: CHAPTER_TITLE,
      contentText: CONTENT_TEXT,
    });

    expect(prompt).toContain('（暂无账本条目）');
  });
});

describe('buildDeepAuditCriticPrompts', () => {
  it('系统提示词强制五维 JSON 契约并声明及格分', () => {
    const { system, prompt } = buildDeepAuditCriticPrompts({
      bookTitle: BOOK_TITLE,
      chapterTitle: CHAPTER_TITLE,
      contentText: CONTENT_TEXT,
      minPassScore: 82,
      bookOutline: {
        mainPlot: '沈砚重返剑道巅峰。',
        worldSetting: '九霄大陆。',
        styleGuide: '冷峻克制。',
        endingPlan: '剑冢对决。',
      },
      cards: [
        {
          id: '44444444-4444-4444-8444-444444444444',
          category: 'character',
          title: '沈砚',
          summary: '青云宗弃徒',
          content: '',
          aliases: [],
          tags: [],
          pinned: false,
          sortOrder: 1,
          embedding: null,
        },
      ],
      storyLedger: STORY_LEDGER,
      recentSummaries: [{ chapterTitle: '第2章 断剑', summary: '断剑认主。' }],
      chapterOutline: '沈砚在青石镇遭遇伏笔。',
      instruction: '重点看章末钩子。',
    });

    for (const field of [
      'overallScore',
      'passed',
      'dimensions',
      'consistency',
      'pacing',
      'characterVoice',
      'hookStrength',
      'proseQuality',
      'issues',
    ]) {
      expect(system).toContain(field);
    }
    expect(system).toContain('82');
    expect(system).toContain('审稿质检');

    expect(prompt).toContain('全书总大纲');
    expect(prompt).toContain('设定卡');
    expect(prompt).toContain('人物状态与伏笔账本');
    expect(prompt).toContain('前序章节摘要');
    expect(prompt).toContain('本章细纲');
    expect(prompt).toContain('重点看章末钩子。');
    expect(prompt).toContain(CONTENT_TEXT);
  });
});

describe('buildLedgerReconcilePrompts', () => {
  it('系统提示词声明 updates JSON 契约与账本枚举语义', () => {
    const { system, prompt } = buildLedgerReconcilePrompts({
      bookTitle: BOOK_TITLE,
      chapterTitle: CHAPTER_TITLE,
      contentText: CONTENT_TEXT,
      existingLedger: STORY_LEDGER,
      instruction: '只关注伏笔推进。',
    });

    expect(system).toContain('设定档案员');
    expect(system).toContain('"updates"');
    expect(system).toContain('character_state');
    expect(system).toContain('foreshadowing');
    expect(system).toContain('world_event');
    expect(system).toContain('planted');

    expect(prompt).toContain(BOOK_TITLE);
    expect(prompt).toContain('已有账本');
    expect(prompt).toContain('青石镇伏击（planted）');
    expect(prompt).toContain('只关注伏笔推进。');
    expect(prompt).toContain(CONTENT_TEXT);
  });
});

describe('parseDeepAuditReview', () => {
  it('解析标准 JSON 并回传完整五维得分', () => {
    const parsed = parseDeepAuditReview(
      JSON.stringify({
        overallScore: 88,
        passed: true,
        dimensions: {
          consistency: 90,
          pacing: 86,
          characterVoice: 88,
          hookStrength: 92,
          proseQuality: 84,
        },
        summary: '节奏紧凑，钩子有效。',
        issues: ['第3段环境描写略长'],
      }),
      75,
    );

    expect(parsed.overallScore).toBe(88);
    expect(parsed.passed).toBe(true);
    expect(parsed.dimensions).toEqual({
      consistency: 90,
      pacing: 86,
      characterVoice: 88,
      hookStrength: 92,
      proseQuality: 84,
    });
    expect(parsed.summary).toBe('节奏紧凑，钩子有效。');
    expect(parsed.issues).toEqual(['第3段环境描写略长']);

    expect(
      workflowAuditReportSchema.safeParse({
        overallScore: parsed.overallScore,
        passed: parsed.passed,
        dimensions: parsed.dimensions,
        summary: parsed.summary,
        issues: parsed.issues,
      }).success,
    ).toBe(true);
  });

  it('支持代码块包裹与夹杂说明文本', () => {
    const raw = [
      '以下是审校结果：',
      '```json',
      JSON.stringify({
        overallScore: 61,
        dimensions: { consistency: 60, pacing: 62, characterVoice: 61, hookStrength: 58, proseQuality: 64 },
        summary: '水词偏多。',
        issues: ['对话重复'],
      }),
      '```',
    ].join('\n');

    const parsed = parseDeepAuditReview(raw, 75);
    expect(parsed.overallScore).toBe(61);
    expect(parsed.passed).toBe(false);
    expect(parsed.issues).toEqual(['对话重复']);
  });

  it('越界分数夹紧到 [0, 100]，缺失维度由综合分兜底，字符串数字可解析', () => {
    const parsed = parseDeepAuditReview(
      JSON.stringify({
        overallScore: 999,
        dimensions: { consistency: -20, pacing: '88' },
        summary: '极端分数',
      }),
      75,
    );

    expect(parsed.overallScore).toBe(100);
    expect(parsed.passed).toBe(true);
    expect(parsed.dimensions).toEqual({
      consistency: 0,
      pacing: 88,
      characterVoice: 100,
      hookStrength: 100,
      proseQuality: 100,
    });
  });

  it('缺失 overallScore 时由分项均分兜底', () => {
    const parsed = parseDeepAuditReview(
      JSON.stringify({
        dimensions: { consistency: 80, pacing: 80, characterVoice: 80, hookStrength: 80, proseQuality: 80 },
        summary: '五维一致。',
      }),
      75,
    );

    expect(parsed.overallScore).toBe(80);
    expect(parsed.passed).toBe(true);
  });

  it('模型自评 passed 低于及格线时强制为 false', () => {
    const parsed = parseDeepAuditReview(
      JSON.stringify({ overallScore: 50, passed: true, summary: '自评通过但分很低' }),
      75,
    );

    expect(parsed.overallScore).toBe(50);
    expect(parsed.passed).toBe(false);
  });

  it('完全无法解析时兜底通过且绝不抛异常', () => {
    const parsed = parseDeepAuditReview('这段正文写得还行（模型没有按 JSON 输出）', 75);

    expect(parsed.overallScore).toBe(75);
    expect(parsed.passed).toBe(true);
    expect(parsed.issues).toEqual([]);
    expect(parsed.summary).toContain('模型没有按 JSON 输出');

    expect(workflowAuditReportSchema.safeParse(parsed).success).toBe(true);
  });
});

describe('parseLedgerReconciliation', () => {
  it('解析 updates 数组并保留合法字段', () => {
    const updates = parseLedgerReconciliation(
      JSON.stringify({
        updates: [
          {
            entryType: 'foreshadowing',
            entityName: '青石镇伏击',
            status: 'progressed',
            summary: '伏击者露出真容。',
            evidence: '“你们终于来了。”',
          },
          {
            entryType: 'character_state',
            entityName: '沈砚',
            status: 'active',
            summary: '旧伤复发。',
          },
        ],
      }),
    );

    expect(updates).toHaveLength(2);
    expect(updates[0]).toEqual({
      entryType: 'foreshadowing',
      entityName: '青石镇伏击',
      status: 'progressed',
      summary: '伏击者露出真容。',
      evidence: '“你们终于来了。”',
    });
    expect(updates[1]?.evidence).toBe('');
  });

  it('支持直接数组形态与代码块包裹', () => {
    const updates = parseLedgerReconciliation(
      ['```json', JSON.stringify([{ entryType: 'world_event', entityName: '青云宗大比', status: 'resolved' }]), '```'].join(
        '\n',
      ),
    );

    expect(updates).toEqual([
      {
        entryType: 'world_event',
        entityName: '青云宗大比',
        status: 'resolved',
        summary: '',
        evidence: '',
      },
    ]);
  });

  it('过滤非法条目：空名称 / 未知 entryType / 非对象', () => {
    const updates = parseLedgerReconciliation(
      JSON.stringify({
        updates: [
          { entryType: 'foreshadowing', entityName: '   ', status: 'planted' },
          { entryType: 'unknown_type', entityName: '沈砚', status: 'active' },
          'not-an-object',
          { entryType: 'character_state', entityName: '沈砚' },
        ],
      }),
    );

    expect(updates).toHaveLength(1);
    expect(updates[0]?.entityName).toBe('沈砚');
    // 缺失 status 时回退 active
    expect(updates[0]?.status).toBe('active');
  });

  it('按 (entryType, entityName) 去重并保留最新一条', () => {
    const updates = parseLedgerReconciliation(
      JSON.stringify({
        updates: [
          { entryType: 'character_state', entityName: '沈砚', status: 'active', summary: '旧状态' },
          { entryType: 'character_state', entityName: '沈砚', status: 'resolved', summary: '新状态' },
          { entryType: 'foreshadowing', entityName: '沈砚', status: 'planted', summary: '同名但类型不同' },
        ],
      }),
    );

    expect(updates).toHaveLength(2);
    expect(updates[0]?.summary).toBe('新状态');
    expect(updates[0]?.status).toBe('resolved');
    expect(updates[1]?.entryType).toBe('foreshadowing');
  });

  it('字段按共享上限裁剪', () => {
    const updates = parseLedgerReconciliation(
      JSON.stringify({
        updates: [
          {
            entryType: 'character_state',
            entityName: '沈'.repeat(200),
            status: 'active',
            summary: '摘'.repeat(1_500),
            evidence: '证'.repeat(900),
          },
        ],
      }),
    );

    expect(updates[0]?.entityName).toHaveLength(120);
    expect(updates[0]?.summary).toHaveLength(1_000);
    expect(updates[0]?.evidence).toHaveLength(600);
  });

  it('完全无法解析时返回空数组（绝不抛异常）', () => {
    expect(parseLedgerReconciliation('模型没有按 JSON 输出')).toEqual([]);
    expect(parseLedgerReconciliation('')).toEqual([]);
    expect(parseLedgerReconciliation('{"updates": "not-an-array"}')).toEqual([]);
  });
});
