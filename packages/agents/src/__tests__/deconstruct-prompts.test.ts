import { describe, expect, it } from 'vitest';
import { referenceBlueprintDataSchema, type ReferenceBlueprintData } from '@fanxiaoshuo/shared';
import {
  DECONSTRUCT_SAMPLE_CHAR_LIMIT,
  buildDeconstructPrompts,
  parseDeconstructOutput,
  type DeconstructChapterInput,
  type DeconstructPromptInput,
} from '../index.js';

/**
 * AI 拆书提示词与结构化解析单测：
 * 覆盖原创性护栏、样章预算均匀截断（首尾锚点保留）、元信息拆书路径，
 * 以及 JSON / Markdown 代码块 / 顶层字段 / 纯文本 / 超长字段等解析容错场景。
 */

const FALLBACK = { title: '星海旧梦', platform: 'fanqie', genre: '都市异能' } as const;

/** 构造指定字数的样章：开头与结尾带唯一锚点，中段为填充字符。 */
function buildChapter(
  chapterIndex: number,
  fillerLength: number,
  filler = '甲',
): DeconstructChapterInput {
  return {
    chapterIndex,
    title: `第${chapterIndex + 1}章 样章标题${chapterIndex + 1}`,
    contentText: `开头锚点${chapterIndex + 1}${filler.repeat(fillerLength)}结尾锚点${chapterIndex + 1}`,
  };
}

function buildInput(overrides: Partial<DeconstructPromptInput> = {}): DeconstructPromptInput {
  return {
    title: '星海旧梦',
    author: '某作者',
    platform: 'fanqie',
    genre: '都市异能',
    tags: ['都市异能', '扮猪吃虎'],
    synopsis: '退役飞行员在滨海小城重启人生，却卷入一场跨越十年的旧案。',
    metrics: {
      wordCountHint: 1_200_000,
      rating: 9.2,
      heatScore: '收藏 12 万',
      statusLabel: '连载中',
      notes: '开篇三章节奏极快',
    },
    chapters: [buildChapter(0, 3_000), buildChapter(1, 3_000), buildChapter(2, 3_000)],
    ...overrides,
  };
}

/** 合法蓝图载荷（用于解析用例）。 */
function buildBlueprintPayload(): ReferenceBlueprintData {
  return {
    goldenThreeChapters: {
      openingHook: '开篇以一场失败的降落把主角推入绝境。',
      chapter1Goal: '交代主角处境与旧案线索。',
      chapter2Goal: '阻力升级，首次小兑现。',
      chapter3Goal: '完成第一个闭环并抬高悬念。',
      pacingCurve: '钩子 → 加压 → 兑现 → 再钩子。',
    },
    styleDna: {
      pov: '第三人称限知视角。',
      sentenceRhythm: '短句推进，长句收束情绪。',
      dialogueRatio: '对话约占 40%。',
      emotionalTone: '克制中带压迫感。',
      signatureTechniques: ['动作替代情绪', '章末留白'],
      forbiddenCliches: ['禁止嘴角勾起弧度', '禁止空气凝固'],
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
    promptDirective: '开篇 300 字内进入强冲突，章末用未完成动作收束。',
  };
}

describe('buildDeconstructPrompts（原创拆书提示词）', () => {
  it('包含平台风味、市场指标、简介、样章与原创性硬性护栏', () => {
    const prompts = buildDeconstructPrompts(buildInput());

    expect(prompts.system).toContain('总编策划');
    expect(prompts.prompt).toContain('番茄风味');
    expect(prompts.prompt).toContain('都市异能');
    expect(prompts.prompt).toContain('收藏 12 万');
    expect(prompts.prompt).toContain('跨越十年的旧案');
    expect(prompts.prompt).toContain('开头锚点1');
    expect(prompts.prompt).toContain('结尾锚点3');

    expect(prompts.system).toContain('严禁在 summary、blueprint 的任何字段以及 promptDirective 中照搬或改写原著人名');
    expect(prompts.system).toContain('严禁引用、改写、拼贴原文句子');
    expect(prompts.system).toContain('只允许抽象提炼');
    expect(prompts.system).toContain('"goldenThreeChapters"');
    expect(prompts.system).toContain('"promptDirective"');
    expect(prompts.prompt).toContain('请仅输出符合要求的 JSON 对象');
  });

  it('额外关注点会注入提示词', () => {
    const prompts = buildDeconstructPrompts(buildInput({ focusNote: '重点看章末钩子密度' }));
    expect(prompts.prompt).toContain('重点看章末钩子密度');
  });

  it('样章总文本超限时按章均匀截断，并保留每章首尾锚点', () => {
    const chapters = [buildChapter(0, 20_000), buildChapter(1, 20_000), buildChapter(2, 20_000)];
    const prompts = buildDeconstructPrompts(buildInput({ chapters }));

    // 填充字符总量被约束在预算内（不会出现单章吃掉全部预算）
    const fillerCount = (prompts.prompt.match(/甲/g) ?? []).length;
    expect(fillerCount).toBeLessThanOrEqual(DECONSTRUCT_SAMPLE_CHAR_LIMIT);
    expect(fillerCount).toBeGreaterThan(DECONSTRUCT_SAMPLE_CHAR_LIMIT / 2);

    for (const index of [1, 2, 3]) {
      expect(prompts.prompt).toContain(`开头锚点${index}`);
      expect(prompts.prompt).toContain(`结尾锚点${index}`);
    }
    expect((prompts.prompt.match(/中段省略/g) ?? []).length).toBe(3);
  });

  it('短章全量保留，剩余预算让给长章', () => {
    const chapters = [buildChapter(0, 10, '乙'), buildChapter(1, 40_000, '丙'), buildChapter(2, 40_000, '丁')];
    const prompts = buildDeconstructPrompts(buildInput({ chapters }));

    expect(prompts.prompt).toContain('开头锚点1');
    expect(prompts.prompt).toContain('结尾锚点1');
    const shortChapterFillers = (prompts.prompt.match(/乙/g) ?? []).length;
    expect(shortChapterFillers).toBe(10);

    const longFillers = (prompts.prompt.match(/[丙丁]/g) ?? []).length;
    expect(longFillers).toBeLessThanOrEqual(DECONSTRUCT_SAMPLE_CHAR_LIMIT);
    expect(longFillers).toBeGreaterThan(DECONSTRUCT_SAMPLE_CHAR_LIMIT / 2);
  });

  it('无样章时基于元信息与简介做轻量拆解', () => {
    const prompts = buildDeconstructPrompts(buildInput({ chapters: [] }));

    expect(prompts.prompt).toContain('未提供样章正文');
    expect(prompts.prompt).toContain('基于元信息的结构推测');
    expect(prompts.prompt).toContain('跨越十年的旧案');
    expect(prompts.prompt).toContain('番茄风味');
  });
});

describe('parseDeconstructOutput（结构化容错解析）', () => {
  it('解析 Markdown 代码块内包裹在 blueprint 键下的蓝图', () => {
    const payload = { summary: '都市异能的快节奏拆书总览。', blueprint: buildBlueprintPayload() };
    const raw = ['```json', JSON.stringify(payload), '```'].join('\n');

    const parsed = parseDeconstructOutput(raw, FALLBACK);

    expect(parsed.summary).toContain('快节奏拆书总览');
    expect(parsed.blueprint.goldenThreeChapters.openingHook).toContain('失败的降落');
    expect(parsed.blueprint.conflictPattern.coreLoop).toContain('轻视');
    expect(parsed.blueprint.characterArchetypes).toHaveLength(1);
    expect(referenceBlueprintDataSchema.safeParse(parsed.blueprint).success).toBe(true);
  });

  it('兼容顶层直接返回 goldenThreeChapters 的形态，并从夹杂说明文本中抽取 JSON', () => {
    const payload = { summary: '顶层直接返回蓝图字段。', ...buildBlueprintPayload() };
    const raw = `拆书分析如下：\n${JSON.stringify(payload)}\n以上为本次拆书结果。`;

    const parsed = parseDeconstructOutput(raw, FALLBACK);

    expect(parsed.summary).toContain('顶层直接返回');
    expect(parsed.blueprint.styleDna.dialogueRatio).toContain('40%');
    expect(referenceBlueprintDataSchema.safeParse(parsed.blueprint).success).toBe(true);
  });

  it('超长字段、超量清单与超量人物原型按共享契约安全截断', () => {
    const payload = buildBlueprintPayload();
    const raw = JSON.stringify({
      summary: '摘'.repeat(12_000),
      blueprint: {
        ...payload,
        goldenThreeChapters: { ...payload.goldenThreeChapters, openingHook: '钩'.repeat(3_000) },
        styleDna: {
          ...payload.styleDna,
          signatureTechniques: Array.from({ length: 40 }, (_, index) => `手法${index}·${'技'.repeat(400)}`),
          forbiddenCliches: Array.from({ length: 40 }, (_, index) => `套话${index}·${'禁'.repeat(400)}`),
        },
        characterArchetypes: Array.from({ length: 30 }, (_, index) => ({
          roleType: `功能位${index}·${'角'.repeat(300)}`,
          traits: '特'.repeat(2_000),
          dynamicWithProtagonist: '关'.repeat(2_000),
        })),
        promptDirective: '令'.repeat(9_000),
      },
    });

    const parsed = parseDeconstructOutput(raw, FALLBACK);

    expect(parsed.summary.length).toBeLessThanOrEqual(5_000);
    expect(parsed.blueprint.goldenThreeChapters.openingHook.length).toBeLessThanOrEqual(600);
    expect(parsed.blueprint.styleDna.signatureTechniques.length).toBeLessThanOrEqual(12);
    expect(parsed.blueprint.styleDna.forbiddenCliches.length).toBeLessThanOrEqual(12);
    expect(parsed.blueprint.styleDna.signatureTechniques.every((item) => item.length <= 120)).toBe(true);
    expect(parsed.blueprint.characterArchetypes.length).toBeLessThanOrEqual(8);
    expect(parsed.blueprint.promptDirective.length).toBeLessThanOrEqual(3_000);
    expect(referenceBlueprintDataSchema.safeParse(parsed.blueprint).success).toBe(true);
  });

  it('纯文本无法解析时确定性降级，保留精简摘要到 summary 与 promptDirective', () => {
    const rawText = '开篇节奏极快，前三章完成两次小兑现，章末用新线索收束。';

    const parsed = parseDeconstructOutput(rawText, FALLBACK);

    expect(parsed.summary).toContain('开篇节奏极快');
    expect(parsed.blueprint.promptDirective).toContain('开篇节奏极快');
    expect(parsed.blueprint.goldenThreeChapters.openingHook.length).toBeGreaterThan(0);
    expect(parsed.blueprint.styleDna.forbiddenCliches.length).toBeGreaterThan(0);
    expect(referenceBlueprintDataSchema.safeParse(parsed.blueprint).success).toBe(true);
  });

  it('空输出时使用含书名的兜底蓝图，且绝不抛出解析异常', () => {
    const parsed = parseDeconstructOutput('', FALLBACK);

    expect(parsed.summary).toContain('星海旧梦');
    expect(parsed.blueprint.promptDirective).toContain('番茄风味');
    expect(referenceBlueprintDataSchema.safeParse(parsed.blueprint).success).toBe(true);
  });

  it('字段缺失的 JSON 用元信息兜底补全，仍通过共享契约校验', () => {
    const parsed = parseDeconstructOutput(
      JSON.stringify({
        summary: '只有摘要的残缺返回。',
        blueprint: { goldenThreeChapters: { openingHook: '只有一个钩子。' } },
      }),
      FALLBACK,
    );

    expect(parsed.summary).toContain('只有摘要');
    expect(parsed.blueprint.goldenThreeChapters.openingHook).toBe('只有一个钩子。');
    expect(parsed.blueprint.goldenThreeChapters.chapter1Goal.length).toBeGreaterThan(0);
    expect(parsed.blueprint.conflictPattern.coreLoop.length).toBeGreaterThan(0);
    expect(referenceBlueprintDataSchema.safeParse(parsed.blueprint).success).toBe(true);
  });
});
