import { describe, expect, it } from 'vitest';
import {
  chapterBlueprintSchema,
  DEFAULT_WORKFLOW_SEGMENT_COUNT,
  type ChapterBlueprint,
} from '@fanxiaoshuo/shared';
import {
  buildDeslopPrompts,
  buildPlatformFlavorDirective,
  buildSegmentDraftPrompts,
  buildSegmentRefinePrompts,
  buildStandardSceneBeats,
  buildStructuredBlueprintPrompts,
  formatChapterBlueprintAsOutline,
  parseStructuredBlueprint,
  type ContextReferenceBlueprintInput,
} from '../index.js';

/* -------------------------------------------------------------------------- */
/*                                   测试基线                                  */
/* -------------------------------------------------------------------------- */

const BLUEPRINT: ChapterBlueprint = chapterBlueprintSchema.parse({
  chapterGoal: '迫使沈青梧当众接下生死状',
  sceneBeats: [
    '起势：沈青梧在演武台被内门师兄逼迫签下生死状。',
    '升级：对方以境界压人，沈青梧当众受辱。',
    '留钩：断剑在夜里自行鸣响。',
  ],
  coreConflict: '沈青梧与内门师兄的实力与辈分差距',
  turningPoint: '长老当众读出断剑的旧案记录',
  foreshadowingHooks: ['埋设：断剑上的缺口', '回收：旧案卷宗的签名'],
  characterStates: ['沈青梧：左肩受伤，心境转冷'],
  endingHook: '断剑在夜里自行鸣响，剑身浮出第二个名字',
});

const BLUEPRINT_JSON = JSON.stringify({
  chapterGoal: BLUEPRINT.chapterGoal,
  sceneBeats: BLUEPRINT.sceneBeats,
  coreConflict: BLUEPRINT.coreConflict,
  turningPoint: BLUEPRINT.turningPoint,
  foreshadowingHooks: BLUEPRINT.foreshadowingHooks,
  characterStates: BLUEPRINT.characterStates,
  endingHook: BLUEPRINT.endingHook,
});

const REFERENCE_BLUEPRINT: ContextReferenceBlueprintInput = {
  title: '星海旧梦',
  platformFlavor: 'qidian',
  genre: '东方玄幻',
  summary: '三章内完成两次小兑现。',
  blueprint: {
    goldenThreeChapters: {
      openingHook: '开篇以失败的试炼把主角推入绝境。',
      chapter1Goal: '交代处境与旧案线索。',
      chapter2Goal: '阻力升级并首次小兑现。',
      chapter3Goal: '完成闭环并抬高悬念。',
      pacingCurve: '钩子 → 加压 → 兑现 → 再钩子。',
    },
    styleDna: {
      pov: '第三人称限知视角。',
      sentenceRhythm: '短句推进，长句收束。',
      dialogueRatio: '对话约占 40%。',
      emotionalTone: '克制中带压迫感。',
      signatureTechniques: ['动作替代情绪'],
      forbiddenCliches: ['禁止「嘴角勾起一抹弧度」式笑容'],
    },
    conflictPattern: {
      coreLoop: '轻视 → 压制 → 反打 → 升级。',
      hookDensity: '每章 2–3 个钩子。',
      payoffStyle: '小爽点每章兑现一次。',
      cliffhangerFormula: '进展出现时引入新事实，制造两难。',
    },
    characterArchetypes: [],
    promptDirective: '开篇 300 字内进入强冲突，章末用未完成动作收束。',
  },
};

/* -------------------------------------------------------------------------- */
/*                          结构化章节蓝图：提示词构建                          */
/* -------------------------------------------------------------------------- */

describe('结构化章节蓝图提示词', () => {
  it('默认按 3 拍要求输出 sceneBeats，并注入大纲 / 前情 / 设定卡 / 平台风味 / 参考蓝图', () => {
    const prompts = buildStructuredBlueprintPrompts({
      bookTitle: '断剑问天',
      genre: '东方玄幻',
      bookOutline: {
        mainPlot: '少年持断剑北上问道',
        worldSetting: '九州灵气衰微',
        styleGuide: '冷峻克制',
        endingPlan: '剑归九州',
      },
      referenceBlueprint: REFERENCE_BLUEPRINT,
      cards: [
        {
          id: '33333333-3333-4333-8333-333333333333',
          category: 'character',
          title: '沈青梧',
          summary: '断剑持有者，性情克制。',
          content: '沈青梧，十七岁，断剑持有者。',
          aliases: [],
          tags: [],
          pinned: false,
          sortOrder: 0,
        },
      ],
      recentSummaries: [
        {
          chapterTitle: '第一章 下山',
          summary: '沈青梧带着断剑离开山门。',
          keyEvents: ['离开山门'],
        },
      ],
      prevChapter: {
        title: '第一章 下山',
        contentText: '山门在身后合上，他没有回头。',
      },
      chapterTitle: '第二章 问剑',
      platformFlavor: 'fanqie',
      instruction: '本章必须出现第一次当众打脸',
    });

    expect(prompts.system).toContain('结构化章节蓝图规划');
    expect(prompts.system).toContain('sceneBeats 必须严格给出 3 条');
    expect(prompts.system).toContain('endingHook');

    expect(prompts.prompt).toContain('《断剑问天》');
    expect(prompts.prompt).toContain('题材：东方玄幻');
    expect(prompts.prompt).toContain('少年持断剑北上问道');
    expect(prompts.prompt).toContain('沈青梧带着断剑离开山门');
    expect(prompts.prompt).toContain('山门在身后合上');
    expect(prompts.prompt).toContain('断剑持有者，性情克制');
    expect(prompts.prompt).toContain('参考拆书蓝图');
    expect(prompts.prompt).toContain('严禁照搬原著人名');
    expect(prompts.prompt).toContain('番茄风味');
    expect(prompts.prompt).toContain('《第二章 问剑》');
    expect(prompts.prompt).toContain('3 条叙事节拍');
    expect(prompts.prompt).toContain('本章必须出现第一次当众打脸');
  });

  it('sceneBeats 数量要求跟随 segmentCount，并在无参考蓝图时不注入蓝图护栏', () => {
    const prompts = buildStructuredBlueprintPrompts({
      bookTitle: '断剑问天',
      chapterTitle: '第二章 问剑',
      segmentCount: 4,
    });

    expect(prompts.system).toContain('sceneBeats 必须严格给出 4 条');
    expect(prompts.prompt).toContain('4 条叙事节拍');
    expect(prompts.prompt).not.toContain('参考拆书蓝图');
    expect(prompts.prompt).toContain('（未提供全书总大纲）');
    expect(prompts.prompt).toContain('（暂无前序章节摘要）');
  });
});

/* -------------------------------------------------------------------------- */
/*                          结构化章节蓝图：容错解析                            */
/* -------------------------------------------------------------------------- */

describe('parseStructuredBlueprint 容错解析', () => {
  it('解析 Markdown 代码块包裹的合法 JSON', () => {
    const blueprint = parseStructuredBlueprint(
      ['说明文字（应被忽略）', '```json', BLUEPRINT_JSON, '```'].join('\n'),
      '第二章 问剑',
    );

    expect(blueprint).toEqual(BLUEPRINT);
    expect(() => chapterBlueprintSchema.parse(blueprint)).not.toThrow();
  });

  it('从夹杂说明文字的文本中抽取首个 JSON 对象', () => {
    const blueprint = parseStructuredBlueprint(
      `好的，这里是蓝图：${BLUEPRINT_JSON} 希望符合要求。`,
      '第二章 问剑',
    );

    expect(blueprint.chapterGoal).toBe(BLUEPRINT.chapterGoal);
    expect(blueprint.sceneBeats).toEqual(BLUEPRINT.sceneBeats);
    expect(blueprint.endingHook).toBe(BLUEPRINT.endingHook);
  });

  it('清洗超长字段与超量数组，保证结果仍通过共享契约校验', () => {
    const longText = '贪'.repeat(1_200);
    const blueprint = parseStructuredBlueprint(
      JSON.stringify({
        chapterGoal: longText,
        sceneBeats: Array.from({ length: 9 }, (_item, index) => `第 ${index + 1} 拍：${'拍'.repeat(900)}`),
        coreConflict: longText,
        turningPoint: longText,
        foreshadowingHooks: Array.from({ length: 12 }, (_item, index) => `伏笔 ${index + 1}`),
        characterStates: Array.from({ length: 14 }, (_item, index) => `状态 ${index + 1}`),
        endingHook: longText,
      }),
      '第二章 问剑',
    );

    expect(Array.from(blueprint.chapterGoal)).toHaveLength(600);
    expect(blueprint.sceneBeats).toHaveLength(6);
    expect(Array.from(blueprint.sceneBeats[0] ?? '')).toHaveLength(600);
    expect(blueprint.foreshadowingHooks).toHaveLength(8);
    expect(blueprint.characterStates).toHaveLength(10);
    expect(() => chapterBlueprintSchema.parse(blueprint)).not.toThrow();
  });

  it('纯文本兜底：按句切分为节拍并保证至少 1 条 sceneBeats', () => {
    const blueprint = parseStructuredBlueprint(
      '核心目标：沈青梧上山问剑。主要冲突：内门师兄以境界压人。章末钩子：断剑在夜里自行鸣响。',
      '第二章 问剑',
      DEFAULT_WORKFLOW_SEGMENT_COUNT,
    );

    expect(blueprint.sceneBeats.length).toBeGreaterThanOrEqual(1);
    expect(blueprint.sceneBeats.length).toBeLessThanOrEqual(DEFAULT_WORKFLOW_SEGMENT_COUNT);
    expect(blueprint.sceneBeats[0]).toContain('沈青梧上山问剑');
    expect(blueprint.chapterGoal).toContain('核心目标');
    expect(() => chapterBlueprintSchema.parse(blueprint)).not.toThrow();
  });

  it('纯文本兜底按 expectedBeats 切分节拍', () => {
    const blueprint = parseStructuredBlueprint(
      '沈青梧在演武台被逼签下生死状。对方以境界压人，他当众受辱。长老当众读出断剑的旧案记录。断剑在夜里自行鸣响。',
      '第二章 问剑',
      2,
    );

    expect(blueprint.sceneBeats).toHaveLength(2);
  });

  it('空文本与完全不可用载荷都收敛为合法兜底蓝图（绝不抛异常）', () => {
    for (const raw of ['', '   ', '模型今天不想输出 JSON', '[]', '{ 这不是 JSON }', 'null']) {
      const blueprint = parseStructuredBlueprint(raw, '第二章 问剑');
      expect(blueprint.sceneBeats.length).toBeGreaterThanOrEqual(1);
      expect(() => chapterBlueprintSchema.parse(blueprint)).not.toThrow();
    }

    const empty = parseStructuredBlueprint('', '');
    expect(empty.sceneBeats.length).toBeGreaterThanOrEqual(1);
    expect(empty.chapterGoal).toContain('本章');
  });
});

/* -------------------------------------------------------------------------- */
/*                          结构化章节蓝图：细纲渲染                            */
/* -------------------------------------------------------------------------- */

describe('formatChapterBlueprintAsOutline', () => {
  it('把结构化蓝图渲染为写手可直接执行的中文细纲', () => {
    const outline = formatChapterBlueprintAsOutline(BLUEPRINT);

    expect(outline).toContain(`核心目标：${BLUEPRINT.chapterGoal}`);
    expect(outline).toContain(`主要冲突：${BLUEPRINT.coreConflict}`);
    expect(outline).toContain('推进节拍：');
    expect(outline).toContain('1. 起势：沈青梧在演武台被内门师兄逼迫签下生死状。');
    expect(outline).toContain('3. 留钩：断剑在夜里自行鸣响。');
    expect(outline).toContain(`关键转折：${BLUEPRINT.turningPoint}`);
    expect(outline).toContain('伏笔钩子：');
    expect(outline).toContain('- 埋设：断剑上的缺口');
    expect(outline).toContain('人物状态：');
    expect(outline).toContain(`章末钩子：${BLUEPRINT.endingHook}`);
  });

  it('空字段自动跳过，不输出空标题行', () => {
    const outline = formatChapterBlueprintAsOutline(
      chapterBlueprintSchema.parse({ sceneBeats: ['起势：主角被逐出宗门。'] }),
    );

    expect(outline).toBe('推进节拍：\n1. 起势：主角被逐出宗门。');
    expect(outline).not.toContain('主要冲突');
    expect(outline).not.toContain('章末钩子');
  });
});

/* -------------------------------------------------------------------------- */
/*                              分段起草与衔接精修                             */
/* -------------------------------------------------------------------------- */

describe('分段起草与衔接精修提示词', () => {
  const baseInput = {
    baseSystemPrompt: '你是「梵小说」的执笔写手。',
    baseUserPrompt: '## 全书总大纲与世界观\n九州灵气衰微',
    blueprint: BLUEPRINT,
  } as const;

  it('单拍起草只写当前拍，并只携带已写正文尾部 ~800 字', () => {
    const previousText = `HEAD_MARKER${'水'.repeat(5_000)}TAIL_MARKER`;
    const prompts = buildSegmentDraftPrompts({
      ...baseInput,
      beatIndex: 1,
      totalBeats: 3,
      beatDescription: BLUEPRINT.sceneBeats[1] ?? '',
      previousText,
      targetBeatWords: 900,
      referenceBlueprint: REFERENCE_BLUEPRINT,
      platformFlavor: 'fanqie',
    });

    expect(prompts.system).toContain('第 2 / 3 拍分段成文');
    expect(prompts.system).toContain('约 900 字');
    expect(prompts.system).toContain('只写本次这一拍的正文');
    expect(prompts.system).toContain('严禁照搬原著人名');

    expect(prompts.prompt).toContain('## 全书总大纲与世界观');
    expect(prompts.prompt).toContain('【本章结构化蓝图】');
    expect(prompts.prompt).toContain('【当前拍 2】');
    expect(prompts.prompt).toContain('【本拍任务（第 2 拍）】');
    expect(prompts.prompt).toContain(BLUEPRINT.sceneBeats[1] ?? '');
    expect(prompts.prompt).toContain('TAIL_MARKER');
    expect(prompts.prompt).not.toContain('HEAD_MARKER');
    expect(prompts.prompt).toContain('番茄风味');
    expect(prompts.prompt).toContain('请直接输出第 2 拍正文');
    expect(prompts.prompt).not.toContain('请直接输出第 1 拍正文');
  });

  it('首拍无前文时给出场景切入引导', () => {
    const prompts = buildSegmentDraftPrompts({
      ...baseInput,
      beatIndex: 0,
      totalBeats: 3,
      beatDescription: BLUEPRINT.sceneBeats[0] ?? '',
      previousText: '',
      targetBeatWords: 1_000,
    });

    expect(prompts.prompt).toContain('本章首拍尚无前文');
    expect(prompts.prompt).toContain('请直接输出第 1 拍正文');
    expect(prompts.prompt).not.toContain('番茄风味');
  });

  it('衔接精修要求保留全部拍的核心事件且不得缩水', () => {
    const prompts = buildSegmentRefinePrompts({
      baseSystemPrompt: baseInput.baseSystemPrompt,
      chapterTitle: '第二章 问剑',
      blueprint: BLUEPRINT,
      draftText: '第一拍正文。第二拍正文。第三拍正文。',
      totalBeats: 3,
      targetWords: 3_000,
      platformFlavor: 'qidian',
    });

    expect(prompts.system).toContain('3 拍初稿的衔接精修');
    expect(prompts.system).toContain('约 3000 字');
    expect(prompts.system).toContain('90%');
    expect(prompts.prompt).toContain('【核心事件清单（逐条确认仍在正文中）】');
    expect(prompts.prompt).toContain('第一拍正文。第二拍正文。第三拍正文。');
    expect(prompts.prompt).toContain('起点风味');
  });
});

/* -------------------------------------------------------------------------- */
/*                                平台风味指令                                 */
/* -------------------------------------------------------------------------- */

describe('buildPlatformFlavorDirective', () => {
  it('为 5 种平台风味输出互不相同的原创中文指令', () => {
    const fanqie = buildPlatformFlavorDirective('fanqie');
    const qidian = buildPlatformFlavorDirective('qidian');
    const jjwxc = buildPlatformFlavorDirective('jjwxc');
    const zongheng = buildPlatformFlavorDirective('zongheng');
    const other = buildPlatformFlavorDirective('other');

    expect(fanqie).toContain('番茄风味');
    expect(fanqie).toContain('前 300 字');
    expect(qidian).toContain('起点风味');
    expect(qidian).toContain('伏笔');
    expect(jjwxc).toContain('晋江风味');
    expect(jjwxc).toContain('人物关系');
    expect(zongheng).toContain('纵横风味');
    expect(zongheng).toContain('热血');
    expect(other).toContain('通用/其他');
    expect(other).toContain('长篇连载');

    const directives = new Set([fanqie, qidian, jjwxc, zongheng, other]);
    expect(directives.size).toBe(5);
  });

  it('未指定平台风味时返回空字符串', () => {
    expect(buildPlatformFlavorDirective(null)).toBe('');
    expect(buildPlatformFlavorDirective(undefined)).toBe('');
  });
});

/* -------------------------------------------------------------------------- */
/*                               去 AI 味提示词                                */
/* -------------------------------------------------------------------------- */

describe('buildDeslopPrompts', () => {
  it('逐条列出命中的 AI 套话与额外禁用词，并锁定剧情事实不变', () => {
    const prompts = buildDeslopPrompts({
      chapterTitle: '第二章 问剑',
      contentText: '他不由得深吸一口气，眼中闪过一丝慌乱。',
      matchedCliches: ['不由得', '深吸一口气', '眼中闪过一丝', '不对劲'],
      extraForbidden: REFERENCE_BLUEPRINT.blueprint.styleDna.forbiddenCliches,
      platformFlavor: 'qidian',
    });

    expect(prompts.system).toContain('去 AI 味精修');
    expect(prompts.system).toContain('硬性事实零变更');
    expect(prompts.system).toContain('不得输出修改说明');

    expect(prompts.prompt).toContain('《第二章 问剑》');
    expect(prompts.prompt).toContain('共 4 类');
    expect(prompts.prompt).toContain('「不由得」');
    expect(prompts.prompt).toContain('「眼中闪过一丝」');
    expect(prompts.prompt).toContain('「不对劲」');
    expect(prompts.prompt).toContain('禁止「嘴角勾起一抹弧度」式笑容');
    expect(prompts.prompt).toContain('起点风味');
    expect(prompts.prompt).toContain('他不由得深吸一口气，眼中闪过一丝慌乱。');
    expect(prompts.prompt).toContain('剧情事实与关键对话不得改动');
    expect(prompts.prompt).not.toContain('本次命中的 AI 套话清单】扫描未命中');
  });

  it('零命中时给出通用清理说明，且不重复列出额外禁用词', () => {
    const prompts = buildDeslopPrompts({
      chapterTitle: '第二章 问剑',
      contentText: '沈青梧把刀横在膝上。',
      matchedCliches: ['不由得'],
      extraForbidden: ['不由得'],
    });

    expect(prompts.prompt).toContain('「不由得」');
    expect(prompts.prompt).not.toContain('【额外禁用表达');

    const withoutMatches = buildDeslopPrompts({
      chapterTitle: '第二章 问剑',
      contentText: '沈青梧把刀横在膝上。',
      matchedCliches: [],
    });
    expect(withoutMatches.prompt).toContain('扫描未命中高频套话');
  });
});

/* -------------------------------------------------------------------------- */
/*                                标准节拍兜底                                 */
/* -------------------------------------------------------------------------- */

describe('buildStandardSceneBeats', () => {
  it('始终以起势入戏开头、以破局留钩收尾', () => {
    expect(buildStandardSceneBeats(3)).toHaveLength(3);
    expect(buildStandardSceneBeats(2)[0]).toContain('起势入戏');
    expect(buildStandardSceneBeats(2)[1]).toContain('破局留钩');
    expect(buildStandardSceneBeats(4)).toHaveLength(4);
    expect(buildStandardSceneBeats(4)[3]).toContain('破局留钩');
    expect(buildStandardSceneBeats(1)).toHaveLength(1);
  });

  it('越界数值被归一化到 1–6 拍', () => {
    expect(buildStandardSceneBeats(0)).toHaveLength(1);
    expect(buildStandardSceneBeats(99)).toHaveLength(6);
  });
});
