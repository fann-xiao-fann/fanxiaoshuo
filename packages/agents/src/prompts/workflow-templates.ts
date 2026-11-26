import {
  chapterBlueprintSchema,
  DEFAULT_WORKFLOW_SEGMENT_COUNT,
  MAX_WORKFLOW_SEGMENT_COUNT,
  MIN_WORKFLOW_SEGMENT_COUNT,
  REFERENCE_PLATFORM_LABELS,
  type ChapterBlueprint,
  type ReferencePlatform,
} from '@fanxiaoshuo/shared';
import type {
  ContextBookOutlineInput,
  ContextPrevChapterInput,
  ContextRecentSummaryInput,
} from '../context/context-assembler.js';
import type { ContextKnowledgeCardInput } from '../context/card-recall.js';
import {
  formatReferenceBlueprintSection,
  type ContextReferenceBlueprintInput,
} from '../context/reference-blueprint.js';
import { buildRoleSystemPrompt } from '../runtime/roles.js';
import {
  extractJsonObjectCandidate,
  renderBookOutline,
  renderCardDigest,
  renderPrevChapterTail,
  renderRecentSummaries,
  stripCodeFences,
  tailOf,
  tryParseJson,
} from './batch-workflow.js';

/**
 * 多流派工作流模板的原创中文提示词引擎（Change 7）。
 *
 * 覆盖四类能力：
 * 1. **结构化章节蓝图**（`blueprint_hitl` 人工审核对象 / `deconstruct_imitate` 分拍骨架）：
 *    `buildStructuredBlueprintPrompts` + `parseStructuredBlueprint` + `formatChapterBlueprintAsOutline`；
 * 2. **分段起草与衔接精修**（`deconstruct_imitate`）：
 *    `buildSegmentDraftPrompts` + `buildSegmentRefinePrompts`；
 * 3. **平台风味节奏指令**（`viral_deslop`）：`buildPlatformFlavorDirective`；
 * 4. **定向去 AI 味精修**：`buildDeslopPrompts`（配套确定性扫描器 `scanAiCliches`）。
 *
 * 所有权：`packages/agents`。本模块只产出纯字符串与纯数据，不接触数据库、HTTP
 * 与任何 AI SDK / Mastra 内部类型，可被 Worker、Server 复用同一份 Prompt 资产。
 *
 * 设计原则：
 * - **解析绝不抛异常**：模型返回 Markdown 代码块、夹杂说明文本甚至纯文本时，
 *   都会收敛为可通过 `chapterBlueprintSchema.parse` 的合法蓝图；
 * - **原创性护栏**：参考拆书蓝图只提供节奏曲线、钩子密度与文风手法，
 *   严禁照搬原著人名、专有名词与具体桥段；
 * - **字数预算确定性**：任何进入提示词的既有正文（上一章 / 已写拍）都按固定字数截尾，
 *   避免上下文随章节推进无界膨胀。
 */

/* -------------------------------------------------------------------------- */
/*                                  长度上限                                   */
/* -------------------------------------------------------------------------- */

/**
 * 以下上限与 `@fanxiaoshuo/shared` 的 `chapterBlueprintSchema` 严格对齐。
 * 共享契约调整时必须同步本文件的归一化上限，否则解析结果会校验失败。
 */
const BLUEPRINT_TEXT_LIMIT = 600;
const BLUEPRINT_LIST_ITEM_LIMIT = 300;
const MAX_SCENE_BEATS = 6;
const MIN_SCENE_BEATS = 1;
const MAX_FORESHADOWING_HOOKS = 8;
const MAX_CHARACTER_STATES = 10;

/** 分段起草时携带「已写正文尾部」的字数上限。 */
const PREVIOUS_TEXT_TAIL_CHARS = 800;

/** 文本兜底时单条节拍的最小有效长度（低于该长度的碎片不当作节拍）。 */
const MIN_FALLBACK_BEAT_CHARS = 6;

/* -------------------------------------------------------------------------- */
/*                                  通用类型                                   */
/* -------------------------------------------------------------------------- */

/** 提示词二元组（系统提示词 + 用户提示词）。 */
export interface WorkflowTemplatePrompts {
  readonly system: string;
  readonly prompt: string;
}

/** 把任意数值归一为受契约约束的节拍数（默认 3，范围 1–6）。 */
function normalizeBeatCount(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) {
    return DEFAULT_WORKFLOW_SEGMENT_COUNT;
  }
  return Math.min(MAX_SCENE_BEATS, Math.max(MIN_SCENE_BEATS, Math.round(value)));
}

/**
 * 构造 `segmentCount` 条标准叙事节拍（蓝图缺失节拍时的确定性兜底）。
 *
 * 固定收束在「起势入戏 →（冲突升级 / 反转铺垫）→ 破局留钩」的推进逻辑上：
 * 首拍负责把读者拉进冲突，末拍负责给下一章留钩，中间拍按需填充。
 */
export function buildStandardSceneBeats(beatCount: number): string[] {
  const count = normalizeBeatCount(beatCount);
  const opening = '起势入戏：用具体动作交代场景与当前目标，把读者直接带进冲突，不做大段背景解释。';
  const closing = '破局留钩：主角付出代价换取部分主动权，用未完成的动作或新出现的事实收尾，给下一章留悬念。';
  if (count <= 1) {
    return [`${opening}${closing}`];
  }

  const middles = [
    '冲突升级：对手加压、代价抬升，把主角逼到必须做出选择的位置，让他付出可见的损失。',
    '反转铺垫：暴露此前被隐藏的线索或误判，让原本占优的一方出现裂缝，为破局铺路。',
    '压力传导：把冲突从个人层面推到势力层面，让旁观者、同门或后台也不得不下场。',
    '代价兑现：主角为当前选择付出具体代价（资源、关系或名声），局势因此更紧。',
  ];
  const steps: string[] = [opening, ...middles.slice(0, count - 2), closing];
  return steps;
}

/** 取文本头部指定字数（按码点计）。 */
function headOf(text: string, maxChars: number): string {
  const chars = Array.from(text);
  if (chars.length <= maxChars) return text;
  return chars.slice(0, maxChars).join('');
}

/** 按码点截断到上限（避免 emoji / 生僻字被切半）。 */
function clampText(text: string, maxChars: number): string {
  return headOf(text, maxChars);
}

/** 读取已解析 JSON 载荷中的字符串字段（非字符串返回空串）。 */
function readTextField(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  if (typeof value !== 'string') return '';
  return value.trim();
}

/** 读取字符串数组字段：丢弃非字符串与空白项、逐项限长、去重、限制条数。 */
function readTextList(value: unknown, maxItems: number, maxChars: number): string[] {
  if (!Array.isArray(value)) return [];
  const result: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const trimmed = clampText(item.trim(), maxChars);
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
    if (result.length >= maxItems) break;
  }
  return result;
}

/** 判断是否为普通对象（排除数组与 null）。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/* -------------------------------------------------------------------------- */
/*                        结构化章节蓝图：提示词构建                            */
/* -------------------------------------------------------------------------- */

/** `buildStructuredBlueprintPrompts` 入参。 */
export interface StructuredBlueprintPromptInput {
  readonly bookTitle: string;
  readonly genre?: string;
  readonly bookOutline?: ContextBookOutlineInput | null;
  /** 作品已绑定的参考拆书蓝图（只借鉴节奏与文风 DNA，严禁照搬内容） */
  readonly referenceBlueprint?: ContextReferenceBlueprintInput | null;
  readonly cards?: readonly ContextKnowledgeCardInput[];
  /** 前序章节摘要，按时间顺序从旧到新 */
  readonly recentSummaries?: readonly ContextRecentSummaryInput[];
  readonly prevChapter?: ContextPrevChapterInput | null;
  readonly chapterTitle: string;
  /** 目标叙事节拍数（默认 3，范围 1–6） */
  readonly segmentCount?: number;
  /** 平台风味（可选，注入节奏偏好；`null` 时不加额外约束） */
  readonly platformFlavor?: ReferencePlatform | null;
  /** 用户对本批次 / 本章的补充指令 */
  readonly instruction?: string;
}

/** 结构化蓝图的输出纪律（字段契约 + 可审核性 + 节拍因果）。 */
const BLUEPRINT_OUTPUT_DISCIPLINE: readonly string[] = [
  '本阶段只规划、不成文：不得输出正文段落、对白、环境描写或作者旁白，只输出可供作者审核的章节蓝图。',
  '输出必须是单个 JSON 对象，不要寒暄、不要解释、不要 Markdown 代码块标记，JSON 之外不得有任何文字。',
  'JSON 字段与类型严格为：{"chapterGoal": "本章核心目标", "sceneBeats": ["节拍1", "节拍2", "节拍3"], "coreConflict": "核心冲突", "turningPoint": "关键转折点", "foreshadowingHooks": ["伏笔钩子"], "characterStates": ["人物状态"], "endingHook": "章尾钩子"}。',
  'chapterGoal 用一句话说清「本章结束时一定要发生的结果」，不超过 120 字，禁止写「推进剧情」这类空目标。',
  'sceneBeats 按阅读顺序串行推进，每个节拍都要包含「谁做了什么 + 遇到什么阻力 + 结果如何」；前一节拍的结果必须是后一节拍的起因，禁止把同质化桥段堆成一章。',
  'coreConflict 必须写清「谁在阻止谁」与「失败代价是什么」；turningPoint 必须是本章局势发生变化的那个具体瞬间，而不是笼统的情绪波动。',
  'foreshadowingHooks 逐条标注是「埋设」还是「回收」，只写可被后文印证的具体物件、信息或承诺，禁止写模糊的气氛暗示。',
  'characterStates 逐条写本章关键人物的位置、伤势、心态与关系变化，供后续章节与审稿核对，不得与设定卡冲突。',
  'endingHook 必须能自然衔接下一章：用未完成的动作、刚刚出现的新事实或两难选择收尾，禁止用总结式感慨收尾。',
  '严格服从全书总大纲与结局规划，本章只推进当前阶段该推进的部分，不得提前写穿后续两三章的主线；确需新增设定时标注「待确认」。',
  '整体蓝图面向人类作者审核，语言必须具体、可执行，能被执笔写手直接照着写，禁止使用「适当铺垫」「增强张力」这类空话。',
];

/** 渲染参考蓝图的「只借节奏、不搬内容」护栏提醒（无蓝图时返回空串）。 */
function renderBlueprintGuardrail(
  referenceBlueprint: ContextReferenceBlueprintInput | null | undefined,
): string {
  if (!referenceBlueprint) return '';
  return [
    '【参考拆书蓝图（只借鉴节奏曲线、钩子密度与文风规律，严禁照搬原著人名、专有名词、原文句子与具体桥段）】',
    formatReferenceBlueprintSection(referenceBlueprint),
  ].join('\n');
}

/**
 * 构建结构化章节蓝图的规划提示词（`blueprint_hitl` 与 `deconstruct_imitate` 共用）。
 *
 * 强制模型输出与 `chapterBlueprintSchema` 一一对应的 JSON，并显式给出节拍数量要求，
 * 让多拍分段成文有稳定的骨架；同时把全书总大纲、设定卡、前情与平台风味一次性交代清楚。
 */
export function buildStructuredBlueprintPrompts(
  input: StructuredBlueprintPromptInput,
): WorkflowTemplatePrompts {
  const beatCount = normalizeBeatCount(input.segmentCount);

  const systemLines: string[] = [
    buildRoleSystemPrompt('showrunner'),
    '',
    '【本次任务：结构化章节蓝图规划】',
    `- 目标叙事节拍数：${beatCount} 条（sceneBeats 必须严格给出 ${beatCount} 条，不得少给或多给）。`,
  ];
  BLUEPRINT_OUTPUT_DISCIPLINE.forEach((rule, index) => {
    systemLines.push(`${index + 1}. ${rule}`);
  });

  const promptLines: string[] = [`作品：《${input.bookTitle.trim() || '（未命名作品）'}》`];
  const genre = input.genre?.trim();
  if (genre) promptLines.push(`题材：${genre}`);

  promptLines.push(
    '',
    '【全书总大纲】',
    renderBookOutline(input.bookOutline),
    '',
    '【前序章节摘要（从旧到新）】',
    renderRecentSummaries(input.recentSummaries),
    '',
    '【上一章尾部衔接参考（只用来把握语气与场景，不要照抄）】',
    renderPrevChapterTail(input.prevChapter),
    '',
    '【关键设定卡摘要】',
    renderCardDigest(input.cards),
  );

  const guardrail = renderBlueprintGuardrail(input.referenceBlueprint);
  if (guardrail) promptLines.push('', guardrail);

  const flavorDirective = buildPlatformFlavorDirective(input.platformFlavor);
  if (flavorDirective) promptLines.push('', flavorDirective);

  promptLines.push(
    '',
    `【本章标题】《${input.chapterTitle.trim() || '（未命名章节）'}》`,
    `【节拍配额】${beatCount} 条叙事节拍（每条 40–160 字，按顺序推进并自带因果）`,
  );

  const instruction = input.instruction?.trim();
  if (instruction) {
    promptLines.push('', '【用户补充指令（优先级最高，需在不违背总大纲的前提下落实）】', instruction);
  }

  promptLines.push('', `请仅输出 1 个包含 ${beatCount} 条 sceneBeats 的 JSON 对象。`);

  return { system: systemLines.join('\n'), prompt: promptLines.join('\n') };
}

/* -------------------------------------------------------------------------- */
/*                        结构化章节蓝图：容错解析                              */
/* -------------------------------------------------------------------------- */

/** 完全无法从模型输出中还原信息时使用的兜底蓝图（模块加载时校验一次，必定合法）。 */
const MINIMAL_BLUEPRINT: ChapterBlueprint = chapterBlueprintSchema.parse({
  sceneBeats: ['按本章既有细纲推进剧情，用具体冲突把本章目标落到人物行动上。'],
});

/** 把已解析的 JSON 载荷归一化为蓝图（完全不可用时返回 `null`）。 */
function normalizeBlueprintPayload(
  value: unknown,
  beatTarget: number,
): ChapterBlueprint | null {
  if (!isRecord(value)) return null;

  const chapterGoal = clampText(readTextField(value, 'chapterGoal'), BLUEPRINT_TEXT_LIMIT);
  const coreConflict = clampText(readTextField(value, 'coreConflict'), BLUEPRINT_TEXT_LIMIT);
  const turningPoint = clampText(readTextField(value, 'turningPoint'), BLUEPRINT_TEXT_LIMIT);
  const endingHook = clampText(readTextField(value, 'endingHook'), BLUEPRINT_TEXT_LIMIT);
  const sceneBeats = readTextList(value['sceneBeats'], MAX_SCENE_BEATS, BLUEPRINT_TEXT_LIMIT);

  // 七个字段全部为空时视为解析失败，交由纯文本兜底（避免把噪声当成蓝图）。
  if (
    !chapterGoal &&
    !coreConflict &&
    !turningPoint &&
    !endingHook &&
    sceneBeats.length === 0
  ) {
    return null;
  }

  return {
    chapterGoal,
    sceneBeats: sceneBeats.length > 0 ? sceneBeats : buildStandardSceneBeats(beatTarget),
    coreConflict,
    turningPoint,
    foreshadowingHooks: readTextList(
      value['foreshadowingHooks'],
      MAX_FORESHADOWING_HOOKS,
      BLUEPRINT_LIST_ITEM_LIMIT,
    ),
    characterStates: readTextList(
      value['characterStates'],
      MAX_CHARACTER_STATES,
      BLUEPRINT_LIST_ITEM_LIMIT,
    ),
    endingHook,
  };
}

/** 按句末标点与换行切分纯文本（保留标点，避免切出半句）。 */
function splitPlainTextClauses(text: string): string[] {
  const clauses: string[] = [];
  for (const line of text.split(/\r?\n+/)) {
    const trimmedLine = line.trim();
    if (!trimmedLine) continue;
    const parts = trimmedLine.match(/[^。；！？!?;]+[。；！？!?;]?/gu) ?? [trimmedLine];
    for (const part of parts) {
      const trimmed = part.trim();
      if (trimmed.length >= MIN_FALLBACK_BEAT_CHARS) clauses.push(trimmed);
    }
  }
  return clauses;
}

/**
 * 纯文本确定性兜底：把模型输出的散文式细纲切分成合法蓝图。
 *
 * 传入的文本已经过代码块剥离与 JSON 抽取失败，因此这里只做确定性切句，
 * 保证无论如何都能返回至少 1 条 `sceneBeats`（绝不抛异常）。
 */
function buildFallbackBlueprint(
  plainText: string,
  fallbackTitle: string,
  beatTarget: number,
): ChapterBlueprint {
  const title = fallbackTitle.trim() || '本章';
  const text = plainText.trim();
  const clauses = splitPlainTextClauses(text).map((clause) =>
    clampText(clause, BLUEPRINT_TEXT_LIMIT),
  );

  const sceneBeats =
    clauses.length > 0 ? clauses.slice(0, Math.max(beatTarget, MIN_SCENE_BEATS)) : buildStandardSceneBeats(beatTarget);

  return {
    chapterGoal: text
      ? clampText(text, BLUEPRINT_TEXT_LIMIT)
      : `完成《${title}》的本章剧情推进，并自然过渡到下一章。`,
    sceneBeats: sceneBeats.length > 0 ? sceneBeats : [...MINIMAL_BLUEPRINT.sceneBeats],
    coreConflict: '',
    turningPoint: '',
    foreshadowingHooks: [],
    characterStates: [],
    endingHook: '',
  };
}

/** 用共享契约做最后一道校验（失败时收敛为最小合法蓝图，绝不抛异常）。 */
function coerceBlueprint(blueprint: ChapterBlueprint): ChapterBlueprint {
  const result = chapterBlueprintSchema.safeParse(blueprint);
  return result.success ? result.data : MINIMAL_BLUEPRINT;
}

/**
 * 容错解析 `showrunner` 返回的结构化章节蓝图。
 *
 * 解析顺序：剥离代码块后整体 `JSON.parse` → 抽取首个 `{ ... }` 再解析 → 纯文本确定性兜底。
 * 所有字段按 `chapterBlueprintSchema` 的上限清洗归一，返回值必定通过
 * `chapterBlueprintSchema.parse(...)`（`sceneBeats` 至少 1 条）。
 *
 * @param rawText 模型原始输出
 * @param fallbackTitle 纯文本兜底时用于生成章目标占位文案的章节标题
 * @param expectedBeats 纯文本兜底时期望切出的节拍数（默认 3，范围 1–6）
 */
export function parseStructuredBlueprint(
  rawText: string,
  fallbackTitle: string,
  expectedBeats?: number,
): ChapterBlueprint {
  const source = typeof rawText === 'string' ? rawText : '';
  const cleaned = stripCodeFences(source);
  const beatTarget = normalizeBeatCount(expectedBeats);

  const direct = normalizeBlueprintPayload(tryParseJson(cleaned), beatTarget);
  if (direct) return coerceBlueprint(direct);

  const objectCandidate = extractJsonObjectCandidate(cleaned);
  if (objectCandidate) {
    const extracted = normalizeBlueprintPayload(tryParseJson(objectCandidate), beatTarget);
    if (extracted) return coerceBlueprint(extracted);
  }

  return coerceBlueprint(buildFallbackBlueprint(cleaned, fallbackTitle, beatTarget));
}

/**
 * 把结构化蓝图渲染为执笔写手可直接执行的章节细纲文本。
 *
 * 既作为 `writer` 成文的骨架，也用于回写 `chapter_summaries.outline`，
 * 因此保持「标题 + 有序列表」的稳定排版，空字段自动跳过、绝不输出空标题行。
 */
export function formatChapterBlueprintAsOutline(blueprint: ChapterBlueprint): string {
  const lines: string[] = [];

  const chapterGoal = blueprint.chapterGoal.trim();
  if (chapterGoal) lines.push(`核心目标：${chapterGoal}`);

  const coreConflict = blueprint.coreConflict.trim();
  if (coreConflict) lines.push(`主要冲突：${coreConflict}`);

  const beats = blueprint.sceneBeats.map((beat) => beat.trim()).filter((beat) => beat.length > 0);
  if (beats.length > 0) {
    lines.push('推进节拍：');
    beats.forEach((beat, index) => {
      lines.push(`${index + 1}. ${beat}`);
    });
  }

  const turningPoint = blueprint.turningPoint.trim();
  if (turningPoint) lines.push(`关键转折：${turningPoint}`);

  const hooks = blueprint.foreshadowingHooks
    .map((hook) => hook.trim())
    .filter((hook) => hook.length > 0);
  if (hooks.length > 0) {
    lines.push('伏笔钩子：');
    hooks.forEach((hook) => {
      lines.push(`- ${hook}`);
    });
  }

  const states = blueprint.characterStates
    .map((state) => state.trim())
    .filter((state) => state.length > 0);
  if (states.length > 0) {
    lines.push('人物状态：');
    states.forEach((state) => {
      lines.push(`- ${state}`);
    });
  }

  const endingHook = blueprint.endingHook.trim();
  if (endingHook) lines.push(`章末钩子：${endingHook}`);

  if (lines.length === 0) {
    return '核心目标：按既有设定推进本章剧情，并把冲突推进到需要下一章回应的位置。';
  }
  return lines.join('\n');
}

/* -------------------------------------------------------------------------- */
/*                        分段起草与衔接精修（拆书仿写）                        */
/* -------------------------------------------------------------------------- */

/** `buildSegmentDraftPrompts` 入参。 */
export interface SegmentDraftPromptInput {
  /** 上下文组装器给出的写作系统提示词（角色边界 + 本书信息 + 动作规则） */
  readonly baseSystemPrompt: string;
  /** 上下文组装器给出的用户提示词（总大纲 / 设定卡 / 前情 / 参考蓝图 / 本章细纲） */
  readonly baseUserPrompt: string;
  /** 本章结构化蓝图（分拍骨架） */
  readonly blueprint: ChapterBlueprint;
  /** 当前节拍下标（0-based） */
  readonly beatIndex: number;
  /** 本章总节拍数 */
  readonly totalBeats: number;
  /** 当前节拍的目标描述 */
  readonly beatDescription: string;
  /** 已写入的正文（只会取尾部 ~800 字用于衔接，避免上下文膨胀） */
  readonly previousText?: string | null;
  /** 本拍目标字数（未传时按整章 3000 字的均分兜底） */
  readonly targetBeatWords?: number;
  readonly referenceBlueprint?: ContextReferenceBlueprintInput | null;
  readonly platformFlavor?: ReferencePlatform | null;
}

/** 单拍字数下限（避免目标字数偏低时切出无意义的碎拍）。 */
const MIN_BEAT_WORDS = 200;

/** 单拍字数上限（防御性上限，避免单拍吃掉整章预算）。 */
const MAX_BEAT_WORDS = 3_000;

/** 归一化单拍目标字数。 */
function normalizeBeatWords(value: number | undefined, totalBeats: number): number {
  if (value !== undefined && Number.isFinite(value) && value > 0) {
    return Math.min(MAX_BEAT_WORDS, Math.max(MIN_BEAT_WORDS, Math.round(value)));
  }
  const perBeat = Math.round(3_000 / Math.max(1, totalBeats));
  return Math.min(MAX_BEAT_WORDS, Math.max(MIN_BEAT_WORDS, perBeat));
}

/** 分段成文的输出纪律。 */
function buildSegmentDraftDiscipline(): readonly string[] {
  return [
    '只写本次这一拍的正文：绝不提前写后面节拍的内容，也不重写已经写过的部分。',
    '开头必须自然承接【已写正文尾部】：顺着上文的最后一个动作、视线或台词往下写，禁止复述上文，禁止「上回说到」「然而」式的作者腔过渡。',
    '本拍收尾停在一个可继续的动作节点或小悬念上，让下一拍能顺畅接住，不要在本拍内部做整章收束。',
    '输出纯正文：不写章节标题、不写节拍编号、不写任何解释、总结或 Markdown 修饰。',
    '与本章蓝图保持一致：不新增与蓝图冲突的人物、能力、地点或时间线；必要的补充设定只做最小必要铺垫。',
    '参考拆书蓝图只提供节奏与文风规律（句式长短、对话密度、钩子位置），严禁照搬原著人名、专有名词、原文句子与具体桥段。',
    '不含 AI 腔套话：不用「不由得」「眼中闪过一丝」「空气仿佛凝固」这类模板表达，把情绪落到具体动作与生理反应上。',
  ];
}

/**
 * 构建单拍分段起草提示词。
 *
 * 关键设计：每拍都复用同一份 `baseSystemPrompt` / `baseUserPrompt`（世界观与细纲不漂移），
 * 只替换「当前拍」的任务描述与「已写正文尾部」，从而在串行成文时保持前段衔接与全局一致。
 */
export function buildSegmentDraftPrompts(
  input: SegmentDraftPromptInput,
): WorkflowTemplatePrompts {
  const totalBeats = Math.max(1, Math.round(input.totalBeats));
  const beatIndex = Math.min(Math.max(0, Math.round(input.beatIndex)), totalBeats - 1);
  const beatNumber = beatIndex + 1;
  const targetBeatWords = normalizeBeatWords(input.targetBeatWords, totalBeats);

  const systemLines: string[] = [
    input.baseSystemPrompt.trim(),
    '',
    `【本次任务：第 ${beatNumber} / ${totalBeats} 拍分段成文】`,
    `- 本拍目标字数：约 ${targetBeatWords} 字（允许上下浮动 20%），写满本拍内容即可，不要为凑字数注水。`,
  ];
  buildSegmentDraftDiscipline().forEach((rule, index) => {
    systemLines.push(`${index + 1}. ${rule}`);
  });

  const beatLines = input.blueprint.sceneBeats
    .map((beat) => beat.trim())
    .filter((beat) => beat.length > 0)
    .map((beat, index) =>
      index === beatIndex ? `- 【当前拍 ${index + 1}】${beat}` : `- 第 ${index + 1} 拍：${beat}`,
    );

  const previousTail = (input.previousText ?? '').trim()
    ? tailOf((input.previousText ?? '').trim(), PREVIOUS_TEXT_TAIL_CHARS).trim()
    : '';

  const promptLines: string[] = [
    input.baseUserPrompt.trim(),
    '',
    '【本章结构化蓝图】',
    formatChapterBlueprintAsOutline(input.blueprint),
  ];

  if (beatLines.length > 0) {
    promptLines.push('', '【本章完整节拍表（本轮只写标注为「当前拍」的那一条）】', ...beatLines);
  }

  promptLines.push(
    '',
    `【本拍任务（第 ${beatNumber} 拍）】`,
    input.beatDescription.trim() || '按本章蓝图推进当前节拍，保持与前后拍的因果衔接。',
    '',
    '【已写正文尾部（用于自然衔接，禁止复述）】',
    previousTail || '（本章首拍尚无前文，请从场景与人物动作直接切入）',
  );

  if (input.referenceBlueprint) {
    promptLines.push(
      '',
      '【参考蓝图文风 DNA 提醒】沿用其叙事视角、句式节奏与钩子密度；原著人名、专有名词、原文句子与具体桥段一律不得照搬，所有专有名词必须原创。',
    );
  }

  const flavorDirective = buildPlatformFlavorDirective(input.platformFlavor);
  if (flavorDirective) promptLines.push('', flavorDirective);

  promptLines.push('', `请直接输出第 ${beatNumber} 拍正文（不要任何前后缀说明）。`);

  return { system: systemLines.join('\n'), prompt: promptLines.join('\n') };
}

/** `buildSegmentRefinePrompts` 入参。 */
export interface SegmentRefinePromptInput {
  /** 上下文组装器给出的写作系统提示词（保持与分段起草同一套角色边界） */
  readonly baseSystemPrompt: string;
  readonly chapterTitle: string;
  /** 本章结构化蓝图（精修时用于核对核心事件是否齐备） */
  readonly blueprint: ChapterBlueprint;
  /** 多拍拼接后的完整初稿 */
  readonly draftText: string;
  /** 本章总节拍数（用于提示接缝数量） */
  readonly totalBeats: number;
  /** 整章目标字数（可选，用于约束精修后不得缩水） */
  readonly targetWords?: number;
  readonly platformFlavor?: ReferencePlatform | null;
}

/** 衔接精修的输出纪律（只消除接缝摩擦，不改剧情事实）。 */
const SEGMENT_REFINE_DISCIPLINE: readonly string[] = [
  '本次输入是把多拍分段草稿按顺序拼接后的完整初稿，你的任务是消除接缝摩擦，而不是重写故事。',
  '重点处理：段落接缝处重复的动作、重复的台词、重复的场景交代、生硬的时间跳转与语速突变。',
  '保留全部核心事件、人物行动、关键对话与伏笔；不得删改剧情事实，不得合并或跳过任何一拍的主要事件。',
  '不得明显压缩篇幅：精修后字数不得少于原稿的 90%，禁止用「后来」「不久后」一笔带过原本展开过的场景。',
  '不新增原作没有的情节、人物与设定；不改变章末钩子的指向，仍然要能自然衔接下一章。',
  '统一叙述人称、称谓、时间线与句长节奏，让整章读起来像一口气写成的。',
  '输出完整精修正文：不写「修改说明」「精修后」等前后缀，不输出分点清单、对照表与 Markdown 标题。',
  '参考蓝图文风与平台风味仅用于节奏校准，严禁照搬原著人名、专有名词、原文句子与具体桥段。',
];

/**
 * 构建「多拍拼接初稿 → 衔接精修」提示词。
 *
 * 只做一次全文润色：消除接缝处的重复与生硬，统一节奏与语速，
 * 同时用蓝图核对核心事件是否齐备，避免精修过程把信息写丢。
 */
export function buildSegmentRefinePrompts(
  input: SegmentRefinePromptInput,
): WorkflowTemplatePrompts {
  const totalBeats = Math.max(1, Math.round(input.totalBeats));
  const targetWords =
    input.targetWords !== undefined && Number.isFinite(input.targetWords) && input.targetWords > 0
      ? Math.round(input.targetWords)
      : null;

  const systemLines: string[] = [
    input.baseSystemPrompt.trim(),
    '',
    `【本次任务：${totalBeats} 拍初稿的衔接精修】`,
  ];
  if (targetWords !== null) {
    systemLines.push(
      `- 整章目标字数：约 ${targetWords} 字（精修后不得明显少于该量级，也不得注水拉长）。`,
    );
  }
  SEGMENT_REFINE_DISCIPLINE.forEach((rule, index) => {
    systemLines.push(`${index + 1}. ${rule}`);
  });

  const promptLines: string[] = [
    `【章节】《${input.chapterTitle.trim() || '（未命名章节）'}》`,
    `【分段拍数】${totalBeats} 拍`,
    '',
    '【本章结构化蓝图（精修后必须仍然全部兑现）】',
    formatChapterBlueprintAsOutline(input.blueprint),
  ];

  const currentBeats = input.blueprint.sceneBeats
    .map((beat) => beat.trim())
    .filter((beat) => beat.length > 0);
  if (currentBeats.length > 0) {
    promptLines.push('', '【核心事件清单（逐条确认仍在正文中）】');
    currentBeats.forEach((beat, index) => {
      promptLines.push(`${index + 1}. ${beat}`);
    });
  }

  const flavorDirective = buildPlatformFlavorDirective(input.platformFlavor);
  if (flavorDirective) promptLines.push('', flavorDirective);

  promptLines.push(
    '',
    '【待精修的拼接初稿】',
    '"""',
    input.draftText.trim(),
    '"""',
    '',
    '【交付要求】',
    '- 直接输出精修后的完整正文。',
    `- ${totalBeats} 拍的主要事件与关键对话一个都不能少。`,
    '- 段落之间不要出现重复的动作或重复的过渡句。',
  );

  return { system: systemLines.join('\n'), prompt: promptLines.join('\n') };
}

/* -------------------------------------------------------------------------- */
/*                              平台风味节奏指令                               */
/* -------------------------------------------------------------------------- */

/** 各平台的风味正文（Clean-room 原创整理，不含任何外部竞品文案）。 */
const PLATFORM_FLAVOR_BODIES: Record<ReferencePlatform, string> = {
  fanqie:
    '开篇前 300 字必须直接甩出冲突或异常：主角当场被冒犯、被追债、被退婚或被碾压，用短句和镜头切换推进，不写大段环境铺陈与背景解释。每一千字至少完成一次小反转，爽点要快、要具体（打脸对象当场失态、实力当场展示、筹码当场到手）。对话简短口语化，多用动作代替心理描写。',
  qidian:
    '先把世界观的规则讲清楚：力量层级、势力格局、代价与限制要在冲突中自然递进呈现，逻辑链必须自洽，不靠巧合解决问题。伏笔要提前埋、能在后文回收；爽点建立在主角对规则的掌握与阶段性突破上。允许适当铺陈，但每一段推进都要提供有效信息，不做原地打转的说明文。',
  jjwxc:
    '聚焦人物关系的张力与情绪细节：把心理动机写透，用眼神、停顿、未说完的话承载情绪，不空喊感情。对话要有辨识度与潜台词，不同人物的立场拉锯比事件本身更重要。氛围描写克制而有质感，不堆砌形容词与模板比喻。',
  zongheng:
    '节奏要热血上扬：主角面对压制敢当场反击，冲突逐层升级，格局从小场景推进到势力与体系的对抗。每章至少安排一次明确的阶段性抬头（实力、身份或筹码发生变化），用短句和前冲动作保持势能，杜绝原地争吵的注水段落。',
  other:
    '按稳健的长篇连载节奏推进：开篇快速交代处境与目标，中段保持冲突与信息增量，章末留下指向下一章的钩子。语言以清楚、具体、可读为先，少用形容词堆砌与生硬的文学比喻。',
};

/**
 * 构建平台风味写作指令。
 *
 * @param platformFlavor 平台风味枚举；`null` / `undefined` 时返回空字符串（调用方按需拼接）
 */
export function buildPlatformFlavorDirective(
  platformFlavor: ReferencePlatform | null | undefined,
): string {
  if (!platformFlavor) return '';
  const body = PLATFORM_FLAVOR_BODIES[platformFlavor];
  if (!body) return '';
  return `【平台风味：${REFERENCE_PLATFORM_LABELS[platformFlavor]}】${body}`;
}

/* -------------------------------------------------------------------------- */
/*                          定向去 AI 味精修（爆款流）                          */
/* -------------------------------------------------------------------------- */

/** `buildDeslopPrompts` 入参。 */
export interface DeslopPromptInput {
  readonly chapterTitle: string;
  /** 待精修正文 */
  readonly contentText: string;
  /** `scanAiCliches` 精确命中的套话词表 */
  readonly matchedCliches: readonly string[];
  /** 追加禁用词（如参考蓝图声明的 `forbiddenCliches`） */
  readonly extraForbidden?: readonly string[];
  readonly platformFlavor?: ReferencePlatform | null;
}

/** 去 AI 味环节的输出纪律（事实零变更 + 只改写法 + 输出完整正文）。 */
const DESLOP_DISCIPLINE: readonly string[] = [
  '硬性事实零变更：人名、地名、势力名、时间线、人物关系、事件因果、关键对话信息与伏笔全部保留，不得增删剧情，不得调换场景顺序。',
  '只处理机械表达：删掉 AI 腔的总结句与排比式感慨，拆掉「仿佛 / 宛如 / 犹如」堆出来的模板比喻，把抽象情绪改成具体可感的动作、物件与生理反应。',
  '逐条清零命中清单：允许整句重写，但不允许用同义套话顶替（把「不由得」换成「忍不住」仍算失败）。',
  '保持口语与人物辨识度：同一人物的语气、用词习惯与称谓必须一致，避免所有角色共用一种腔调。',
  '删除「总之」「与此同时」「值得注意的是」这类议论文式过渡与作者旁白，用场景切换本身完成过渡。',
  '输出必须是完整正文：不得只输出被修改的段落，不得输出修改说明、编号对照、分点清单或 Markdown 标题。',
  '精修后字数不得明显少于原稿（允许 ±10% 浮动），宁可保留有效情节，也不为「降 AI 味」删戏。',
  '平台风味只用于校准节奏与句长，不改变本章已经确定的剧情走向与章末钩子。',
];

/** 归一化词表：去空白、去重、过滤空串（保持原始顺序，便于确定性输出）。 */
function normalizeTermList(terms: readonly string[]): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const term of terms) {
    const trimmed = term.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

/**
 * 构建定向去 AI 味精修提示词。
 *
 * 把 `scanAiCliches` 的确定性命中结果原样告知模型（词表精确、可核验），
 * 并叠加参考蓝图的 `forbiddenCliches` 与平台风味约束，做到「只改写法不改事实」。
 */
export function buildDeslopPrompts(input: DeslopPromptInput): WorkflowTemplatePrompts {
  const matched = normalizeTermList(input.matchedCliches);
  const extraForbidden = normalizeTermList(input.extraForbidden ?? []).filter(
    (term) => !matched.includes(term),
  );

  const systemLines: string[] = [
    buildRoleSystemPrompt('writer'),
    '',
    '【本次任务：去 AI 味精修（只改写法，不改剧情）】',
  ];
  DESLOP_DISCIPLINE.forEach((rule, index) => {
    systemLines.push(`${index + 1}. ${rule}`);
  });

  const promptLines: string[] = [`【章节】《${input.chapterTitle.trim() || '（未命名章节）'}》`, ''];

  if (matched.length > 0) {
    promptLines.push(`【本次命中的 AI 套话清单（共 ${matched.length} 类，精修后必须为 0 命中）】`);
    matched.forEach((term, index) => {
      promptLines.push(`${index + 1}. 「${term}」`);
    });
  } else {
    promptLines.push('【本次命中的 AI 套话清单】扫描未命中高频套话，请按下方通用纪律做一遍机械句式清理。');
  }

  if (extraForbidden.length > 0) {
    promptLines.push('', '【额外禁用表达（来自本书参考蓝图的文风红线，禁止出现）】');
    extraForbidden.forEach((term, index) => {
      promptLines.push(`${index + 1}. 「${term}」`);
    });
  }

  const flavorDirective = buildPlatformFlavorDirective(input.platformFlavor);
  if (flavorDirective) promptLines.push('', flavorDirective);

  promptLines.push(
    '',
    '【待精修正文】',
    '"""',
    input.contentText.trim(),
    '"""',
    '',
    '【交付要求】',
    '- 直接输出精修后的完整正文。',
    '- 命中清单与额外禁用表达在精修后必须为 0 命中。',
    '- 剧情事实与关键对话不得改动，不得添加总结句、作者旁白与章节标题。',
  );

  return { system: systemLines.join('\n'), prompt: promptLines.join('\n') };
}

/* -------------------------------------------------------------------------- */
/*                          分段成文常量（与共享契约对齐）                      */
/* -------------------------------------------------------------------------- */

/** 默认叙事节拍数（与共享 `DEFAULT_WORKFLOW_SEGMENT_COUNT` 完全一致）。 */
export const DEFAULT_SEGMENT_COUNT = DEFAULT_WORKFLOW_SEGMENT_COUNT;

/** 叙事节拍数取值范围（与共享契约保持一致，供工作流防御性归一使用）。 */
export const SEGMENT_COUNT_RANGE = {
  min: MIN_WORKFLOW_SEGMENT_COUNT,
  max: MAX_WORKFLOW_SEGMENT_COUNT,
} as const;
