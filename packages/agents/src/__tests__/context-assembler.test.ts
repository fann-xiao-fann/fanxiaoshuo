import { describe, expect, it } from 'vitest';
import {
  aiContextPreviewResponseSchema,
  aiContextSectionPreviewSchema,
} from '@fanxiaoshuo/shared';
import {
  assembleChapterContext,
  type AssembleChapterContextInput,
  type ContextKnowledgeCardInput,
  type ContextRecentSummaryInput,
  type ContextReferenceBlueprintInput,
  type ContextStoryLedgerInput,
} from '../index.js';

/**
 * 上下文组装器单测：
 * 覆盖完整组装的分段顺序、与共享 `aiContextPreviewResponseSchema` 的字段契合、
 * 超预算时的确定性裁剪顺序与 `truncated` 标记，以及选区 / 总大纲 / 前情开关。
 */

const SELECTED_CARD_ID = '11111111-1111-4111-8111-111111111111';
const PINNED_CARD_ID = '22222222-2222-4222-8222-222222222222';
const RECALLED_CARD_ID = '33333333-3333-4333-8333-333333333333';

const LONG_CONTENT = '他自幼在青云宗外门打杂，直到那一夜剑冢异动才被长老注意。'.repeat(10);
const PINNED_CONTENT = '炼气、筑基、金丹、元婴四大境界，越阶而战必受反噬。'.repeat(6);

const CARDS: readonly ContextKnowledgeCardInput[] = [
  {
    id: SELECTED_CARD_ID,
    category: 'character',
    title: '沈砚',
    summary: '青云宗弃徒，持半枚断剑',
    content: LONG_CONTENT,
    aliases: ['砚哥'],
    tags: ['主角'],
    pinned: false,
    sortOrder: 3,
    embedding: null,
  },
  {
    id: PINNED_CARD_ID,
    category: 'world',
    title: '修行境界',
    summary: '境界划分与越阶代价',
    content: PINNED_CONTENT,
    aliases: [],
    tags: ['设定'],
    pinned: true,
    sortOrder: 1,
    embedding: null,
  },
  {
    id: RECALLED_CARD_ID,
    category: 'foreshadowing',
    title: '伏击',
    summary: '青石镇伏击的幕后主使尚未揭晓',
    content: '',
    aliases: [],
    tags: ['伏笔'],
    pinned: false,
    sortOrder: 2,
    embedding: null,
  },
];

function buildInput(overrides: Partial<AssembleChapterContextInput['options']> = {}): AssembleChapterContextInput {
  return {
    book: {
      title: '剑起青云',
      genre: '仙侠',
      synopsis: '弃徒重返九霄',
      targetChapterWords: 1_500,
    },
    outline: {
      mainPlot: '沈砚被逐出青云宗后重返剑道巅峰。',
      worldSetting: '九霄大陆，宗门林立，剑修与器修相争。',
      styleGuide: '冷峻克制，多用短句，禁忌：不得出现现代名词。',
      endingPlan: '终章于剑冢对决大师兄。',
    },
    cards: CARDS,
    recentSummaries: [
      { chapterTitle: '楔子', summary: '剑冢异动的起源。', keyEvents: ['剑冢开裂'] },
      {
        chapterTitle: '序章 入山',
        summary: '沈砚被收入外门。',
        keyEvents: ['拜入外门', '结识同门'],
      },
      { chapterTitle: '第1章 雨夜', summary: '雨夜夺剑，沈砚重伤。', keyEvents: ['雨夜夺剑'] },
      { chapterTitle: '第2章 断剑', summary: '断剑认主，长老震怒。', keyEvents: ['断剑认主'] },
    ],
    prevChapter: {
      title: '第2章 断剑',
      contentText: '他握紧剑柄。'.repeat(200),
    },
    chapter: {
      title: '第3章 青石镇伏击',
      contentText: '沈砚缓缓抬头。'.repeat(120),
      outline: '沈砚在青石镇遭遇伏击，断剑初鸣。',
    },
    options: {
      action: 'continue',
      instruction: '让伏击者露出真容',
      selectedText: '沈砚缓缓抬头。',
      cardIds: [SELECTED_CARD_ID],
      ...overrides,
    },
  };
}

describe('assembleChapterContext 完整组装', () => {
  it('按固定顺序组装六个分段且不触发裁剪', () => {
    const assembled = assembleChapterContext(buildInput());

    expect(assembled.sections.map((section) => section.key)).toEqual([
      'book-outline',
      'knowledge-cards',
      'recent-summaries',
      'prev-chapter-tail',
      'current-chapter',
      'instruction',
    ]);
    expect(assembled.sections.map((section) => section.label)).toEqual([
      '全书总大纲与世界观',
      '设定卡记忆',
      '前序章节摘要',
      '上一章尾部衔接',
      '当前章节细纲与正文',
      '本轮写作任务与指令',
    ]);

    expect(assembled.truncated).toBe(false);
    expect(assembled.sections.every((section) => section.truncated === false)).toBe(true);
    expect(assembled.maxContextTokens).toBe(8_000);
    expect(assembled.estimatedTokens).toBeLessThanOrEqual(assembled.maxContextTokens);
    expect(assembled.recentSummariesCount).toBe(3);
    expect(assembled.prevChapterTitle).toBe('第2章 断剑');

    expect(assembled.systemPrompt).toContain('剑起青云');
    expect(assembled.systemPrompt).toContain('续写');
    expect(assembled.systemPrompt).toContain('不得出现现代名词');
    expect(assembled.userPrompt).toContain('让伏击者露出真容');
    expect(assembled.userPrompt).not.toContain('楔子');
  });

  it('按「手动勾选 > 常驻置顶 > 智能召回」纳入设定卡', () => {
    const assembled = assembleChapterContext(buildInput());

    expect(assembled.selectedCards.map((card) => card.id)).toEqual([
      SELECTED_CARD_ID,
      PINNED_CARD_ID,
      RECALLED_CARD_ID,
    ]);
    expect(assembled.selectedCards.map((card) => card.reason)).toEqual([
      'selected',
      'pinned',
      'recalled',
    ]);
    expect(assembled.selectedCards.every((card) => card.estimatedTokens > 0)).toBe(true);
    expect(assembled.selectedCards[2]?.score).toBeGreaterThan(0);
  });

  it('每个分段与整体预览均通过共享 Zod 契约校验', () => {
    const assembled = assembleChapterContext(buildInput());

    for (const section of assembled.sections) {
      expect(() => aiContextSectionPreviewSchema.parse(section)).not.toThrow();
    }

    const preview = aiContextPreviewResponseSchema.parse({
      estimatedTokens: assembled.estimatedTokens,
      maxContextTokens: assembled.maxContextTokens,
      truncated: assembled.truncated,
      sections: [...assembled.sections],
      selectedCards: [...assembled.selectedCards],
      recentSummariesCount: assembled.recentSummariesCount,
      prevChapterTitle: assembled.prevChapterTitle,
      systemPromptPreview: assembled.systemPrompt,
      userPromptPreview: assembled.userPrompt,
    });

    expect(preview.sections).toHaveLength(assembled.sections.length);
    expect(preview.systemPromptPreview).toBe(assembled.systemPrompt);
    expect(preview.userPromptPreview).toBe(assembled.userPrompt);
  });

  it('当前章分段包含本章细纲与编辑器选区', () => {
    const assembled = assembleChapterContext(buildInput());
    const currentSection = assembled.sections.find((section) => section.key === 'current-chapter');

    expect(currentSection?.preview).toContain('青石镇遭遇伏击');
    expect(currentSection?.preview).toContain('沈砚缓缓抬头。');
  });
});

describe('assembleChapterContext 预算裁剪', () => {
  it('刚超预算时优先把设定卡正文降级为仅摘要', () => {
    const full = assembleChapterContext(buildInput());
    const tightened = assembleChapterContext(
      buildInput({ maxContextTokens: full.estimatedTokens - 1 }),
    );

    expect(tightened.truncated).toBe(true);
    expect(tightened.estimatedTokens).toBeLessThan(full.estimatedTokens);

    const sectionTruncation = new Map(
      tightened.sections.map((section) => [section.key, section.truncated]),
    );
    expect(sectionTruncation.get('knowledge-cards')).toBe(true);
    expect(sectionTruncation.get('recent-summaries')).toBe(false);
    expect(sectionTruncation.get('prev-chapter-tail')).toBe(false);
    expect(sectionTruncation.get('current-chapter')).toBe(false);
    expect(sectionTruncation.get('book-outline')).toBe(false);
    expect(tightened.recentSummariesCount).toBe(full.recentSummariesCount);
  });

  it('预算极小时继续裁剪摘要、上一章尾部与当前正文并保留勾选卡', () => {
    const assembled = assembleChapterContext(buildInput({ maxContextTokens: 500 }));

    expect(assembled.truncated).toBe(true);
    expect(assembled.recentSummariesCount).toBe(0);
    expect(assembled.sections.map((section) => section.key)).toContain('current-chapter');
    expect(assembled.sections.map((section) => section.key)).toContain('instruction');

    // 手动勾选的卡片始终保留（最高优先级），常驻与自动召回卡可被裁掉
    expect(assembled.selectedCards.map((card) => card.id)).toContain(SELECTED_CARD_ID);
    expect(
      assembled.selectedCards.every((card) => card.reason === 'selected'),
    ).toBe(true);

    const summariesSection = assembled.sections.find((section) => section.key === 'recent-summaries');
    expect(summariesSection).toBeUndefined();
  });

  it('预算充足时不做任何裁剪', () => {
    const assembled = assembleChapterContext(buildInput({ maxContextTokens: 100_000 }));
    expect(assembled.truncated).toBe(false);
    expect(assembled.recentSummariesCount).toBe(3);
  });
});

describe('assembleChapterContext 开关与条数', () => {
  it('关闭总大纲后不再包含对应分段', () => {
    const assembled = assembleChapterContext(buildInput({ includeOutline: false }));
    expect(assembled.sections.some((section) => section.key === 'book-outline')).toBe(false);
  });

  it('关闭上一章尾部衔接口后不再包含对应分段', () => {
    const assembled = assembleChapterContext(buildInput({ includePrevChapterTail: false }));
    expect(assembled.sections.some((section) => section.key === 'prev-chapter-tail')).toBe(false);
    expect(assembled.prevChapterTitle).toBe('第2章 断剑');
  });

  it('maxRecentSummaries = 0 时不纳入任何前情摘要', () => {
    const assembled = assembleChapterContext(buildInput({ maxRecentSummaries: 0 }));
    expect(assembled.recentSummariesCount).toBe(0);
    expect(assembled.sections.some((section) => section.key === 'recent-summaries')).toBe(false);
  });

  it('maxRecentSummaries 只保留最近 N 条（从旧到新排列）', () => {
    const assembled = assembleChapterContext(buildInput({ maxRecentSummaries: 2 }));
    const summariesSection = assembled.sections.find((section) => section.key === 'recent-summaries');

    expect(assembled.recentSummariesCount).toBe(2);
    expect(summariesSection?.preview).toContain('第1章 雨夜');
    expect(summariesSection?.preview).toContain('第2章 断剑');
    expect(summariesSection?.preview).not.toContain('序章 入山');
  });
});

/* -------------------------------------------------------------------------- */
/*                          参考拆书蓝图上下文注入                             */
/* -------------------------------------------------------------------------- */

const REFERENCE_BLUEPRINT: ContextReferenceBlueprintInput = {
  title: '星海旧梦',
  platformFlavor: 'fanqie',
  genre: '都市异能',
  summary: '退役飞行员卷入跨越十年的旧案，三章内完成两次小兑现。',
  blueprint: {
    goldenThreeChapters: {
      openingHook: '开篇以一场失败的降落把主角推入绝境。',
      chapter1Goal: '交代主角处境与旧案线索。',
      chapter2Goal: '阻力升级，首次小兑现。',
      chapter3Goal: '完成第一个闭环并抬高悬念。',
      pacingCurve: '钩子 → 加压 → 兑现 → 再钩子。',
    },
    styleDna: {
      pov: '第三人称限知视角。',
      sentenceRhythm: '短句推进动作，长句收束情绪。',
      dialogueRatio: '对话约占 40%。',
      emotionalTone: '克制中带压迫感。',
      signatureTechniques: ['以具体动作替代情绪形容词', '章末以未完成动作收束'],
      forbiddenCliches: ['禁止「嘴角勾起一抹弧度」式笑容', '禁止「空气仿佛凝固」式氛围套话'],
    },
    conflictPattern: {
      coreLoop: '轻视 → 压制 → 反打 → 升级。',
      hookDensity: '每章 2–3 个钩子。',
      payoffStyle: '小爽点每章兑现一次。',
      cliffhangerFormula: '进展出现时引入新事实，制造两难。',
    },
    characterArchetypes: [
      {
        roleType: '被低估的起步者',
        traits: '观察力强，出手前先确认代价。',
        dynamicWithProtagonist: '同侪竞合。',
      },
    ],
    promptDirective: '开篇 300 字内进入强冲突，章末用未完成动作或新信息收束。',
  },
};

describe('assembleChapterContext 参考拆书蓝图注入', () => {
  it('未绑定（省略或 null）时不产生分段，行为与既有实现完全一致', () => {
    const baseline = assembleChapterContext(buildInput());
    const withNull = assembleChapterContext({ ...buildInput(), referenceBlueprint: null });

    expect(withNull.sections.map((section) => section.key)).toEqual(
      baseline.sections.map((section) => section.key),
    );
    expect(withNull.userPrompt).toBe(baseline.userPrompt);
    expect(withNull.estimatedTokens).toBe(baseline.estimatedTokens);
    expect(withNull.truncated).toBe(baseline.truncated);
  });

  it('在全书总大纲之后、设定卡之前注入，并计入分段账本与 Token 估算', () => {
    const baseline = assembleChapterContext(buildInput({ maxContextTokens: 100_000 }));
    const withBlueprint = assembleChapterContext({
      ...buildInput({ maxContextTokens: 100_000 }),
      referenceBlueprint: REFERENCE_BLUEPRINT,
    });

    expect(withBlueprint.sections.map((section) => section.key)).toEqual([
      'book-outline',
      'reference-blueprint',
      'knowledge-cards',
      'recent-summaries',
      'prev-chapter-tail',
      'current-chapter',
      'instruction',
    ]);

    const section = withBlueprint.sections.find((entry) => entry.key === 'reference-blueprint');
    expect(section?.label).toBe('参考拆书蓝图');
    expect(section?.truncated).toBe(false);
    expect(section?.estimatedTokens).toBeGreaterThan(0);
    expect(section?.preview).toContain('番茄风味');
    expect(section?.preview).toContain('严禁照搬原著人名');
    expect(section?.preview).toContain('禁用套话');
    expect(section?.preview).toContain('轻视 → 压制 → 反打 → 升级');
    expect(section?.preview).toContain('开篇 300 字内进入强冲突');

    expect(withBlueprint.truncated).toBe(false);
    expect(withBlueprint.estimatedTokens).toBeGreaterThan(baseline.estimatedTokens);
    expect(withBlueprint.systemPrompt).toBe(baseline.systemPrompt);
    expect(withBlueprint.userPrompt).toContain('参考拆书蓝图');
  });

  it('预算紧张时按确定性顺序裁剪蓝图正文，并标记 truncated', () => {
    const longDirective = `${'规则'.repeat(1_500)}`;
    const baseInput = {
      book: { title: '断剑问天', genre: '东方玄幻' },
      cards: [],
      recentSummaries: [],
      prevChapter: null,
      chapter: { title: '第一章 降落', contentText: '' },
    } as const;
    const referenceBlueprint = {
      ...REFERENCE_BLUEPRINT,
      blueprint: { ...REFERENCE_BLUEPRINT.blueprint, promptDirective: longDirective },
    } as const;

    // 先测算「无蓝图」时的系统提示词 + 固定分段用量，再只给出足够容纳蓝图开头的剩余预算，
    // 从而可确定性地触发「蓝图正文被头部截断」而不会直接降级为省略占位。
    const baseline = assembleChapterContext({
      ...baseInput,
      options: { action: 'continue', maxContextTokens: 100_000 },
    });
    const assembled = assembleChapterContext({
      ...baseInput,
      referenceBlueprint,
      options: { action: 'continue', maxContextTokens: baseline.estimatedTokens + 200 },
    });

    const section = assembled.sections.find((entry) => entry.key === 'reference-blueprint');
    expect(assembled.truncated).toBe(true);
    expect(section?.truncated).toBe(true);
    expect(section?.preview).toContain('参考拆书蓝图');
    // 截断保留开头，原创性护栏与风格规律仍然可见
    expect(section?.preview).toContain('严禁照搬原著人名');
    expect(assembled.estimatedTokens).toBeLessThanOrEqual(assembled.maxContextTokens);
  });
});

/* -------------------------------------------------------------------------- */
/*                  Change 8：账本注入与混合语义召回（向后兼容）                 */
/* -------------------------------------------------------------------------- */

const STORY_LEDGER: readonly ContextStoryLedgerInput[] = [
  {
    id: 'ledger-character',
    entryType: 'character_state',
    entityName: '沈砚',
    status: 'progressed',
    summary: '断剑认主后剑意初显，但旧伤未愈。',
    evidence: '他握紧剑柄，剑鸣如龙吟。',
    lastChapterTitle: '第2章 断剑',
  },
  {
    id: 'ledger-foreshadowing',
    entryType: 'foreshadowing',
    entityName: '青石镇伏击',
    status: 'planted',
    summary: '幕后主使尚未现身。',
  },
  {
    id: 'ledger-world',
    entryType: 'world_event',
    entityName: '青云宗大比',
    status: 'active',
    summary: '大比临近，各峰暗中角力。',
  },
  {
    id: 'ledger-resolved',
    entryType: 'foreshadowing',
    entityName: '已回收的伏笔',
    status: 'resolved',
    summary: '该线索已回收，不应注入。',
  },
  {
    id: 'ledger-abandoned',
    entryType: 'character_state',
    entityName: '已废弃的配角',
    status: 'abandoned',
    summary: '该人物已废弃，不应注入。',
  },
];

describe('assembleChapterContext 账本注入（Change 8）', () => {
  it('story-ledger 分段位于 knowledge-cards 之后、recent-summaries 之前且只注入活跃条目', () => {
    const assembled = assembleChapterContext({ ...buildInput(), storyLedger: STORY_LEDGER });

    expect(assembled.sections.map((section) => section.key)).toEqual([
      'book-outline',
      'knowledge-cards',
      'story-ledger',
      'recent-summaries',
      'prev-chapter-tail',
      'current-chapter',
      'instruction',
    ]);

    const section = assembled.sections.find((entry) => entry.key === 'story-ledger');
    expect(section?.label).toBe('人物状态与伏笔账本');
    expect(section?.truncated).toBe(false);

    const preview = section?.preview ?? '';
    expect(preview).toContain('沈砚（推进中）');
    expect(preview).toContain('青石镇伏击（已埋设）');
    expect(preview).toContain('青云宗大比（进行中）');
    expect(preview).toContain('正文证据：他握紧剑柄，剑鸣如龙吟。');
    expect(preview).toContain('最近出场：《第2章 断剑》');

    // 分组顺序：人物状态 → 伏笔线索 → 世界事件
    const characterIndex = preview.indexOf('### 人物状态');
    const foreshadowingIndex = preview.indexOf('### 伏笔线索');
    const worldIndex = preview.indexOf('### 世界事件');
    expect(characterIndex).toBeGreaterThanOrEqual(0);
    expect(foreshadowingIndex).toBeGreaterThan(characterIndex);
    expect(worldIndex).toBeGreaterThan(foreshadowingIndex);

    // 已回收 / 已废弃条目绝不注入
    expect(preview).not.toContain('已回收的伏笔');
    expect(preview).not.toContain('已废弃的配角');
  });

  it('无活跃账本条目时不生成 story-ledger 分段（与 Change 3 行为一致）', () => {
    const baseline = assembleChapterContext(buildInput());
    const assembled = assembleChapterContext({
      ...buildInput(),
      storyLedger: STORY_LEDGER.filter(
        (entry) => entry.status === 'resolved' || entry.status === 'abandoned',
      ),
    });

    expect(assembled.sections.map((section) => section.key)).toEqual(
      baseline.sections.map((section) => section.key),
    );
    expect(assembled.userPrompt).toBe(baseline.userPrompt);
    expect(assembled.estimatedTokens).toBe(baseline.estimatedTokens);
  });

  it('预算紧张时按确定性顺序削减账本条目并标记 truncated', () => {
    const baseInput = {
      book: { title: '断剑问天', genre: '东方玄幻' },
      cards: [],
      recentSummaries: [],
      prevChapter: null,
      chapter: { title: '第3章 青石镇伏击', contentText: '' },
    } as const;

    const withoutLedger = assembleChapterContext({
      ...baseInput,
      options: { action: 'continue', maxContextTokens: 100_000 },
    });
    const withLedger = assembleChapterContext({
      ...baseInput,
      storyLedger: STORY_LEDGER,
      options: { action: 'continue', maxContextTokens: 100_000 },
    });

    const assembled = assembleChapterContext({
      ...baseInput,
      storyLedger: STORY_LEDGER,
      options: { action: 'continue', maxContextTokens: withLedger.estimatedTokens - 1 },
    });

    const section = assembled.sections.find((entry) => entry.key === 'story-ledger');
    expect(assembled.truncated).toBe(true);
    expect(section?.truncated).toBe(true);
    expect(assembled.estimatedTokens).toBeLessThanOrEqual(assembled.maxContextTokens);
    expect(assembled.estimatedTokens).toBeGreaterThanOrEqual(withoutLedger.estimatedTokens);

    // 第一刀从末尾削减条目：世界事件条目先被移除，人物状态与伏笔线索仍保留
    const preview = section?.preview ?? '';
    expect(preview).toContain('沈砚（推进中）');
    expect(preview).toContain('青石镇伏击（已埋设）');
    expect(preview).not.toContain('青云宗大比');
  });

  it('预算极度紧张时账本分段保留省略占位且仍标记 truncated', () => {
    const baseInput = {
      book: { title: '断剑问天', genre: '东方玄幻' },
      cards: [],
      recentSummaries: [],
      prevChapter: null,
      chapter: { title: '第3章 青石镇伏击', contentText: '' },
    } as const;

    const withoutLedger = assembleChapterContext({
      ...baseInput,
      options: { action: 'continue', maxContextTokens: 100_000 },
    });
    const assembled = assembleChapterContext({
      ...baseInput,
      storyLedger: STORY_LEDGER,
      options: { action: 'continue', maxContextTokens: withoutLedger.estimatedTokens + 1 },
    });

    const section = assembled.sections.find((entry) => entry.key === 'story-ledger');
    expect(assembled.truncated).toBe(true);
    expect(section?.truncated).toBe(true);
    expect(section?.preview).toContain('因上下文预算限制已省略');
  });
});

describe('assembleChapterContext 前序摘要混合语义召回（Change 8）', () => {
  const EMBEDDED_SUMMARIES: readonly ContextRecentSummaryInput[] = [
    {
      chapterTitle: '第1章 旧案',
      summary: '十年前的旧案卷宗被人悄悄调阅。',
      keyEvents: ['旧案卷宗'],
      embedding: [1, 0, 0, 0],
    },
    {
      chapterTitle: '第2章 试炼',
      summary: '外门试炼中沈砚藏拙。',
      keyEvents: ['外门试炼'],
      embedding: [0, 1, 0, 0],
    },
    { chapterTitle: '第3章 雨夜', summary: '雨夜夺剑。', embedding: [0, 0, 1, 0] },
    { chapterTitle: '第4章 断剑', summary: '断剑认主。', embedding: [0, 0, 1, 0] },
    { chapterTitle: '第5章 离山', summary: '沈砚离山。', embedding: [0, 0, 1, 0] },
    { chapterTitle: '第6章 抵达', summary: '抵达青石镇。', embedding: [0, 0, 1, 0] },
  ];

  it('有查询向量时额外捞回高相关远期摘要并标注「语义召回前情」', () => {
    const assembled = assembleChapterContext({
      ...buildInput(),
      recentSummaries: EMBEDDED_SUMMARIES,
      options: { action: 'continue', queryEmbedding: [1, 0.2, 0, 0] },
    });

    // 默认最近 3 条 + 语义召回 1 条（第1章旧案）
    expect(assembled.recentSummariesCount).toBe(4);

    const preview =
      assembled.sections.find((section) => section.key === 'recent-summaries')?.preview ?? '';
    expect(preview).toContain('（语义召回前情）');
    expect(preview).toContain('《第1章 旧案》（语义召回前情）');
    // 语义召回条目按原时间顺序排在最前
    expect(preview.indexOf('第1章 旧案')).toBeLessThan(preview.indexOf('第4章 断剑'));
    // 相似度不足的历史摘要（第2章 试炼）不被召回
    expect(preview).not.toContain('第2章 试炼');
  });

  it('无语义召回时仅保留最近 N 条（行为与 Change 3 完全一致）', () => {
    const baseline = assembleChapterContext({
      ...buildInput(),
      recentSummaries: EMBEDDED_SUMMARIES,
      options: { action: 'continue' },
    });

    expect(baseline.recentSummariesCount).toBe(3);
    const preview =
      baseline.sections.find((section) => section.key === 'recent-summaries')?.preview ?? '';
    expect(preview).not.toContain('语义召回前情');
    expect(preview).not.toContain('第1章 旧案');
    expect(preview).toContain('第4章 断剑');
    expect(preview).toContain('第6章 抵达');
  });

  it('摘要尚无向量时即使传入查询向量也与既有行为逐字一致', () => {
    const withoutEmbedding = EMBEDDED_SUMMARIES.map(({ embedding: _embedding, ...rest }) => rest);

    const withQuery = assembleChapterContext({
      ...buildInput(),
      recentSummaries: withoutEmbedding,
      options: { action: 'continue', queryEmbedding: [1, 0.2, 0, 0] },
    });
    const withoutQuery = assembleChapterContext({
      ...buildInput(),
      recentSummaries: withoutEmbedding,
      options: { action: 'continue' },
    });

    expect(withQuery.userPrompt).toBe(withoutQuery.userPrompt);
    expect(withQuery.recentSummariesCount).toBe(withoutQuery.recentSummariesCount);
  });
});
