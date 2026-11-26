import {
  REFERENCE_PLATFORM_LABELS,
  referenceBlueprintDataSchema,
  type CharacterArchetype,
  type ReferenceBlueprintData,
  type ReferenceBookMetrics,
  type ReferencePlatform,
} from '@fanxiaoshuo/shared';
import { buildRoleSystemPrompt } from '../runtime/roles.js';

/**
 * AI 拆书（Reference Book Deconstruction）原创中文提示词与结构化产出解析器。
 *
 * 所有权：`packages/agents`。本模块只产出纯字符串与纯数据，不接触数据库、HTTP
 * 与任何 AI SDK / Mastra 内部类型，供 `apps/server` 的 AI 拆书接口与 Worker 复用。
 *
 * 设计原则：
 * - **原创性护栏优先**：提示词硬性禁止照搬原著人名、专有名词与原文句子，只抽象提炼
 *   节奏曲线、钩子密度、冲突循环与文风手法；
 * - **样章预算确定性**：无样章或样章超长时，按「各章均匀分配 + 保留首尾锚点」截断，
 *   避免单章占满全部样本预算；
 * - **解析绝不抛异常**：模型返回 Markdown 代码块、夹杂说明文本甚至纯文本时，
 *   都会收敛为可通过 `referenceBlueprintDataSchema` 校验的合法蓝图。
 */

/* -------------------------------------------------------------------------- */
/*                                  长度上限                                   */
/* -------------------------------------------------------------------------- */

/** 单次拆书注入模型的样章正文总字数上限。 */
export const DECONSTRUCT_SAMPLE_CHAR_LIMIT = 12_000;

/** 简介注入上限（元信息拆书路径的主要依据）。 */
const MAX_SYNOPSIS_INPUT_CHARS = 1_500;

/** 市场备注注入上限。 */
const MAX_METRICS_NOTE_CHARS = 600;

/**
 * 以下上限与 `@fanxiaoshuo/shared` 的 `referenceBlueprintDataSchema` 严格对齐。
 * 共享契约调整时必须同步本文件的归一化上限，否则解析结果会校验失败。
 */
const LIMITS = {
  summary: 5_000,
  openingHook: 600,
  chapterGoal: 500,
  pacingCurve: 1_200,
  pov: 200,
  sentenceRhythm: 500,
  dialogueRatio: 300,
  emotionalTone: 300,
  coreLoop: 600,
  hookDensity: 300,
  payoffStyle: 500,
  cliffhangerFormula: 600,
  roleType: 120,
  archetypeTraits: 500,
  archetypeDynamic: 500,
  styleItem: 120,
  styleItems: 12,
  archetypes: 8,
  promptDirective: 3_000,
} as const;

/* -------------------------------------------------------------------------- */
/*                                  输入类型                                   */
/* -------------------------------------------------------------------------- */

/** 参与拆书的单章样章（`chapterIndex` 从 0 开始，与库表 `chapter_index` 对齐）。 */
export interface DeconstructChapterInput {
  readonly chapterIndex: number;
  readonly title: string;
  readonly contentText: string;
}

/** `buildDeconstructPrompts` 入参。 */
export interface DeconstructPromptInput {
  readonly title: string;
  readonly author?: string;
  readonly platform: ReferencePlatform;
  readonly genre?: string;
  readonly tags?: readonly string[];
  readonly synopsis?: string;
  readonly metrics?: ReferenceBookMetrics;
  /** 选定样章（调用方已按章节顺序排序，默认前 3 章） */
  readonly chapters: readonly DeconstructChapterInput[];
  /** 用户对本次拆书的额外关注点（如「重点看章末钩子」） */
  readonly focusNote?: string;
}

/** 提示词二元组（系统提示词 + 用户提示词）。 */
export interface DeconstructPrompts {
  readonly system: string;
  readonly prompt: string;
}

/** 解析时的确定性兜底信息（仅使用元信息，绝不使用原著专有名词拼装风格指令）。 */
export interface DeconstructParseFallback {
  readonly title: string;
  readonly platform: ReferencePlatform;
  readonly genre?: string;
}

/** 解析结果（可直接落盘 `reference_blueprints`）。 */
export interface ParsedDeconstructOutput {
  readonly summary: string;
  readonly blueprint: ReferenceBlueprintData;
}

/* -------------------------------------------------------------------------- */
/*                                通用文本工具                                 */
/* -------------------------------------------------------------------------- */

/** 按共享 Zod `.max()` 的 JS 长度口径截断。 */
function clampText(value: string, maxLength: number): string {
  const trimmed = value.trim();
  return trimmed.length > maxLength ? trimmed.slice(0, maxLength) : trimmed;
}

/** 归一换行并压缩多余空行。 */
function normalizeWhitespace(value: string): string {
  return value.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** 取文本头部指定字数（按码点计，避免截断代理对）。 */
function headOf(text: string, maxChars: number): string {
  const chars = Array.from(text);
  if (chars.length <= maxChars) return text;
  return `${chars.slice(0, maxChars).join('')}…`;
}

/** 判断是否为普通对象（排除数组与 null）。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 读取记录中的第一个已定义字段。 */
function readKey(record: Record<string, unknown>, keys: readonly string[]): unknown {
  for (const key of keys) {
    const value = record[key];
    if (value !== undefined && value !== null) return value;
  }
  return undefined;
}

/** 把任意标量 / 标量数组渲染为文本。 */
function readTextValue(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) {
    return value
      .map((entry) => readTextValue(entry))
      .filter((entry) => entry.trim().length > 0)
      .join('\n');
  }
  return '';
}

/* -------------------------------------------------------------------------- */
/*                              样章预算与截断                                 */
/* -------------------------------------------------------------------------- */

/**
 * 把样本预算按章均匀分配（水位填充）。
 *
 * 短章直接全量纳入并把剩余预算让给长章；长章之间保持相同配额，
 * 因此不会出现「第一章吃掉全部预算，后两章完全缺席」的退化情况。
 */
function allocateSampleBudget(lengths: readonly number[], budget: number): number[] {
  const allocation: number[] = lengths.map(() => 0);
  let remaining = Math.max(0, Math.floor(budget));
  const open: number[] = [];
  lengths.forEach((length, index) => {
    if (length > 0) open.push(index);
  });

  while (open.length > 0) {
    const quota = Math.floor(remaining / open.length);
    let fitted = false;
    for (let cursor = open.length - 1; cursor >= 0; cursor -= 1) {
      const index = open[cursor];
      if (index === undefined) continue;
      const length = lengths[index] ?? 0;
      if (length <= quota) {
        allocation[index] = length;
        remaining -= length;
        open.splice(cursor, 1);
        fitted = true;
      }
    }
    if (fitted) continue;

    const share = Math.floor(remaining / open.length);
    for (const index of open) allocation[index] = share;
    break;
  }

  return allocation;
}

/** 中段省略标记（保留每章开头与结尾锚点）。 */
const SAMPLE_OMISSION_MARKER = '\n……（中段省略）……\n';

/**
 * 按上限截断单章样章：保留开头（约 60%）与结尾（约 40%）两处锚点，
 * 中段用省略标记替代，确保开篇钩子与章末悬念都能被模型看到。
 */
function truncateSample(text: string, limit: number): string {
  const chars = Array.from(text.trim());
  if (chars.length <= limit) return chars.join('');
  if (limit <= 0) return '';
  if (limit <= SAMPLE_OMISSION_MARKER.length) return chars.slice(0, limit).join('');

  const contentBudget = limit - SAMPLE_OMISSION_MARKER.length;
  const headLength = Math.ceil(contentBudget * 0.6);
  const tailLength = contentBudget - headLength;
  const head = chars.slice(0, headLength).join('');
  const tail = tailLength > 0 ? chars.slice(chars.length - tailLength).join('') : '';
  return `${head}${SAMPLE_OMISSION_MARKER}${tail}`;
}

/** 渲染样章分节（统一注入 `【样章 N】` 标题与截断说明）。 */
function renderChapterSamples(
  chapters: readonly DeconstructChapterInput[],
  allocation: readonly number[],
): string {
  const blocks: string[] = [];

  chapters.forEach((chapter, index) => {
    const original = (chapter.contentText ?? '').trim();
    if (!original) return;
    const quota = allocation[index] ?? 0;
    const originalLength = Array.from(original).length;
    const sample = truncateSample(original, quota);
    if (!sample.trim()) return;

    const title = clampText(chapter.title ?? '', 200) || '（未命名样章）';
    const order = chapter.chapterIndex + 1;
    const truncatedNote =
      originalLength > Array.from(sample).length
        ? `，原 ${originalLength} 字，本次保留首尾锚点 ${Array.from(sample).length} 字`
        : `，共 ${originalLength} 字`;
    blocks.push(`【样章 ${index + 1}｜第 ${order} 章】${title}${truncatedNote}\n${sample}`);
  });

  return blocks.join('\n\n');
}

/* -------------------------------------------------------------------------- */
/*                                 Prompt 构造                                 */
/* -------------------------------------------------------------------------- */

/** 原创性硬性护栏（系统提示词最高优先级）。 */
const ORIGINALITY_GUARDRAILS: readonly string[] = [
  '严禁在 summary、blueprint 的任何字段以及 promptDirective 中照搬或改写原著人名、专有地名、宗门/势力名、功法/法宝/招式名等专有名词。',
  '严禁引用、改写、拼贴原文句子，也严禁复述具体桥段、具体对话与具体情节走向。',
  '只允许抽象提炼：节奏曲线、开篇钩子密度、冲突循环、爽点兑现节奏、章末悬念公式与文风手法（视角、句式、对话占比、情绪基调）。',
  '人物只写功能位原型（如「被低估的入门者」「伪善的仲裁者」「沉默的引路人」），不得出现原作姓名或可识别身份。',
  'promptDirective 必须是可直接拼入另一部原创作品写作提示词的抽象风格指令，不含任何专有名词与可识别桥段。',
];

/** 系统提示词中的 JSON 输出纪律。 */
const DECONSTRUCT_OUTPUT_DISCIPLINE: readonly string[] = [
  '只输出单个 JSON 对象，禁止输出 Markdown 代码块、寒暄、解释或 JSON 之外的任何文字。',
  '结构必须严格为：{"summary": "拆书总览", "blueprint": {"goldenThreeChapters": {"openingHook": "开篇钩子", "chapter1Goal": "第一章目标", "chapter2Goal": "第二章目标", "chapter3Goal": "第三章目标", "pacingCurve": "三章节奏曲线"}, "styleDna": {"pov": "叙述视角", "sentenceRhythm": "句式节奏", "dialogueRatio": "对话占比", "emotionalTone": "情绪基调", "signatureTechniques": ["标志性手法"], "forbiddenCliches": ["必须规避的套话"]}, "conflictPattern": {"coreLoop": "核心冲突循环", "hookDensity": "钩子密度", "payoffStyle": "爽点兑现节奏", "cliffhangerFormula": "章末悬念公式"}, "characterArchetypes": [{"roleType": "功能位", "traits": "性格与能力特征", "dynamicWithProtagonist": "与主角的关系张力"}], "promptDirective": "可直接复用的浓缩风格指令"}}。',
  `长度上限：summary ≤ ${LIMITS.summary} 字；openingHook ≤ ${LIMITS.openingHook} 字；chapter1Goal / chapter2Goal / chapter3Goal ≤ ${LIMITS.chapterGoal} 字；pacingCurve ≤ ${LIMITS.pacingCurve} 字；pov ≤ ${LIMITS.pov} 字；sentenceRhythm ≤ ${LIMITS.sentenceRhythm} 字；dialogueRatio ≤ ${LIMITS.dialogueRatio} 字；emotionalTone ≤ ${LIMITS.emotionalTone} 字；coreLoop ≤ ${LIMITS.coreLoop} 字；hookDensity ≤ ${LIMITS.hookDensity} 字；payoffStyle ≤ ${LIMITS.payoffStyle} 字；cliffhangerFormula ≤ ${LIMITS.cliffhangerFormula} 字；promptDirective ≤ ${LIMITS.promptDirective} 字。`,
  `数组上限：signatureTechniques 与 forbiddenCliches 各 3–${LIMITS.styleItems} 条、每条 ≤ ${LIMITS.styleItem} 字；characterArchetypes 2–${LIMITS.archetypes} 条，每条 roleType ≤ ${LIMITS.roleType} 字、traits 与 dynamicWithProtagonist 各 ≤ ${LIMITS.archetypeDynamic} 字。`,
  '全部文案使用简体中文，专有名词必须原创；禁止出现「作为 AI」「以下是」「根据你提供的」等元叙述。',
  '若只提供元信息与简介，请明确在 summary 中说明这是基于元信息的结构推测，仍然必须输出完整 blueprint 字段，不得留空或返回占位符。',
];

/** 渲染市场指标分节（无任何指标时返回空数组）。 */
function renderMetrics(metrics: ReferenceBookMetrics | undefined): string[] {
  if (!metrics) return [];
  const lines: string[] = [];

  if (typeof metrics.wordCountHint === 'number' && metrics.wordCountHint > 0) {
    lines.push(`书单标注字数：约 ${metrics.wordCountHint} 字`);
  }
  if (typeof metrics.rating === 'number') {
    lines.push(`书单评分：${metrics.rating}/10`);
  }
  const heatScore = metrics.heatScore?.trim();
  if (heatScore) lines.push(`市场热度：${clampText(heatScore, 64)}`);
  const statusLabel = metrics.statusLabel?.trim();
  if (statusLabel) lines.push(`连载状态：${clampText(statusLabel, 64)}`);
  const notes = metrics.notes?.trim();
  if (notes) lines.push(`书单备注：${headOf(normalizeWhitespace(notes), MAX_METRICS_NOTE_CHARS)}`);

  return lines;
}

/**
 * 构建单次 AI 拆书调用的系统提示词与用户提示词。
 *
 * 系统提示词 = 总编策划角色边界 + 拆书任务 + 原创性硬性护栏 + 严格 JSON 输出纪律；
 * 用户提示词 = 作品元信息 + 市场指标 + 简介 + 预算内样章样本 + 额外关注点。
 */
export function buildDeconstructPrompts(input: DeconstructPromptInput): DeconstructPrompts {
  const systemLines: string[] = [
    buildRoleSystemPrompt('showrunner'),
    '',
    '【本次任务：参考作品拆书（节奏与文风规律提炼）】',
    '把给定参考作品的样章或元信息拆解为「可复用的写作规律蓝图」，用于指导另一部原创作品，而不是复刻它的内容。',
    '',
    '【原创性硬性护栏（违反任一条即判定本次拆书失败）】',
  ];
  ORIGINALITY_GUARDRAILS.forEach((rule, index) => {
    systemLines.push(`${index + 1}. ${rule}`);
  });

  systemLines.push('', '【输出纪律（必须逐条遵守）】');
  DECONSTRUCT_OUTPUT_DISCIPLINE.forEach((rule, index) => {
    systemLines.push(`${index + 1}. ${rule}`);
  });

  const promptLines: string[] = [
    `参考作品：《${clampText(input.title, 200) || '（未命名参考作品）'}》`,
    `平台风味：${REFERENCE_PLATFORM_LABELS[input.platform] ?? '通用/其他'}（${input.platform}）`,
  ];

  const author = input.author?.trim();
  if (author) promptLines.push(`作者：${clampText(author, 120)}`);

  const genre = input.genre?.trim();
  if (genre) promptLines.push(`题材：${clampText(genre, 80)}`);

  const tags = (input.tags ?? []).map((tag) => tag.trim()).filter((tag) => tag.length > 0);
  if (tags.length > 0) promptLines.push(`市场标签：${tags.slice(0, 20).join('、')}`);

  const metricLines = renderMetrics(input.metrics);
  if (metricLines.length > 0) {
    promptLines.push('', '【市场指标（来自本地书单，仅供参考）】', ...metricLines);
  }

  const synopsis = input.synopsis?.trim();
  if (synopsis) {
    promptLines.push(
      '',
      '【作品简介（节选，仅用于判断题材与主线走向，禁止摘抄进蓝图）】',
      headOf(normalizeWhitespace(synopsis), MAX_SYNOPSIS_INPUT_CHARS),
    );
  }

  const chapters = input.chapters;
  const lengths = chapters.map((chapter) => Array.from((chapter.contentText ?? '').trim()).length);
  const hasSample = lengths.some((length) => length > 0);

  if (hasSample) {
    const allocation = allocateSampleBudget(lengths, DECONSTRUCT_SAMPLE_CHAR_LIMIT);
    promptLines.push(
      '',
      `【样章样本（共 ${chapters.length} 章，总样本上限 ${DECONSTRUCT_SAMPLE_CHAR_LIMIT} 字，已按章均匀截断并保留首尾锚点）】`,
      renderChapterSamples(chapters, allocation),
    );
  } else {
    promptLines.push(
      '',
      '【样章样本】',
      '（未提供样章正文）请仅依据上面的作品元信息、市场指标与简介做轻量结构拆解：推断题材的黄金三章节奏、常见冲突循环与文风倾向，并在 summary 中明确标注「基于元信息的结构推测」。',
    );
  }

  const focusNote = input.focusNote?.trim();
  if (focusNote) {
    promptLines.push('', '【本次拆书额外关注点（在不违背原创性护栏的前提下优先回答）】', clampText(focusNote, 1_000));
  }

  promptLines.push('', '请仅输出符合要求的 JSON 对象。');

  return { system: systemLines.join('\n'), prompt: promptLines.join('\n') };
}

/* -------------------------------------------------------------------------- */
/*                              JSON 容错提取                                  */
/* -------------------------------------------------------------------------- */

/** Markdown 代码块（可带语言标记）。 */
const CODE_FENCE_PATTERN = /```[A-Za-z]*[ \t]*\r?\n?([\s\S]*?)```/g;

/** 去掉 ```json ... ``` / ``` ... ``` 包裹，保留内部内容。 */
function stripCodeFences(rawText: string): string {
  return rawText.replace(CODE_FENCE_PATTERN, (_match, inner: string) => inner);
}

/** 安全 `JSON.parse`：任何异常都返回 `undefined`。 */
function tryParseJson(candidate: string): unknown {
  const trimmed = candidate.trim();
  if (!trimmed) return undefined;
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * 抽取文本中的首个完整 JSON 对象（按花括号配平扫描，正确跳过字符串内的括号与转义）。
 * 应对模型在 JSON 前后夹杂解释文本或输出多个对象的情况。
 */
function extractFirstJsonObject(text: string): string | null {
  const start = text.indexOf('{');
  if (start < 0) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let index = start; index < text.length; index += 1) {
    const char = text[index];

    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (char === '\\') {
        escaped = true;
      } else if (char === '"') {
        inString = false;
      }
      continue;
    }

    if (char === '"') {
      inString = true;
    } else if (char === '{') {
      depth += 1;
    } else if (char === '}') {
      depth -= 1;
      if (depth === 0) return text.slice(start, index + 1);
    }
  }

  return null;
}

/** 依次尝试整体解析与首个 JSON 对象解析。 */
function extractPayload(rawText: string): unknown {
  const cleaned = stripCodeFences(rawText).trim();
  const direct = tryParseJson(cleaned);
  if (direct !== undefined) return direct;
  const objectCandidate = extractFirstJsonObject(cleaned);
  return objectCandidate ? tryParseJson(objectCandidate) : undefined;
}

/* -------------------------------------------------------------------------- */
/*                            蓝图字段归一化                                   */
/* -------------------------------------------------------------------------- */

/** 读取记录中的第一个非空文本字段。 */
function readText(record: Record<string, unknown>, keys: readonly string[]): string {
  for (const key of keys) {
    const text = normalizeWhitespace(readTextValue(record[key]));
    if (text) return text;
  }
  return '';
}

/** 取非空文本并截断到上限，为空时使用兜底文本。 */
function pickText(primary: unknown, fallback: string, maxLength: number): string {
  const text = normalizeWhitespace(readTextValue(primary));
  return clampText(text || fallback, maxLength);
}

/** 把任意数组 / 分隔字符串归一化为去重限量的文本数组。 */
function normalizeList(value: unknown, maxCount: number, maxLength: number): string[] {
  const rawEntries: unknown[] = Array.isArray(value) ? value : [value];
  const result: string[] = [];

  for (const entry of rawEntries) {
    for (const chunk of readTextValue(entry).split(/[\n,，、;；|]+/)) {
      const text = clampText(chunk, maxLength);
      if (!text || result.includes(text)) continue;
      result.push(text);
      if (result.length >= maxCount) return result;
    }
  }

  return result;
}

/** 归一化风格清单：模型未提供时回落到兜底清单。 */
function pickList(
  primary: unknown,
  fallback: readonly string[],
  maxCount: number,
  maxLength: number,
): string[] {
  const normalized = normalizeList(primary, maxCount, maxLength);
  return normalized.length > 0 ? normalized : fallback.slice(0, maxCount).map((item) => clampText(item, maxLength));
}

/** 归一化人物原型（兼容纯字符串条目 / 中英文字段别名）。 */
function normalizeArchetypes(value: unknown): CharacterArchetype[] {
  const entries = Array.isArray(value) ? value : [];
  const result: CharacterArchetype[] = [];

  for (const entry of entries) {
    if (result.length >= LIMITS.archetypes) break;

    if (typeof entry === 'string') {
      const text = clampText(normalizeWhitespace(entry), LIMITS.archetypeTraits);
      if (!text) continue;
      const firstLine = text.split('\n')[0] ?? '';
      result.push({
        roleType: clampText(firstLine, LIMITS.roleType) || '功能位原型',
        traits: text,
        dynamicWithProtagonist: '',
      });
      continue;
    }

    const record = isRecord(entry) ? entry : {};
    const roleType = clampText(
      readText(record, ['roleType', 'role_type', 'role', 'name']),
      LIMITS.roleType,
    );
    const traits = clampText(
      readText(record, ['traits', 'trait', 'description', 'summary']),
      LIMITS.archetypeTraits,
    );
    const dynamicWithProtagonist = clampText(
      readText(record, ['dynamicWithProtagonist', 'dynamic_with_protagonist', 'dynamic', 'relationship']),
      LIMITS.archetypeDynamic,
    );
    if (!roleType && !traits && !dynamicWithProtagonist) continue;

    result.push({
      roleType: roleType || '功能位原型',
      traits,
      dynamicWithProtagonist,
    });
  }

  return result;
}

/** 兜底蓝图（纯元信息推导，不含任何原著专有名词）。 */
function buildFallbackBlueprint(fallback: DeconstructParseFallback): ReferenceBlueprintData {
  const platformLabel = REFERENCE_PLATFORM_LABELS[fallback.platform] ?? '通用/其他';
  const genre = clampText(fallback.genre?.trim() ?? '', 80) || '当前题材';

  return {
    goldenThreeChapters: {
      openingHook: clampText(
        `开篇 300 字内抛出与「${genre}」题材直接相关的强冲突：主角在具体场景中被迫付出可见代价，同时暴露身份反差与核心困境，结尾留下一个尚未解释的异常事件。`,
        LIMITS.openingHook,
      ),
      chapter1Goal: clampText(
        '交代主角处境与规则底线，让读者在第一章结束前明确「他想要什么、谁在阻止他、代价是什么」。',
        LIMITS.chapterGoal,
      ),
      chapter2Goal: clampText(
        '加压与首次反转：让阻力升级为具体损失，并在章末给出第一次小幅兑现（能力、线索或盟友）。',
        LIMITS.chapterGoal,
      ),
      chapter3Goal: clampText(
        '完成第一个小闭环：解决表层冲突并揭示更大矛盾的入口，用新的悬念把读者带向第四章。',
        LIMITS.chapterGoal,
      ),
      pacingCurve: clampText(
        `${platformLabel}节奏：第一章以钩子与信息密度取胜，第二章升级冲突并加速，第三章完成首个爽点闭环并抬高悬念；整体呈现「钩子 → 加压 → 兑现 → 再钩子」的三拍推进。`,
        LIMITS.pacingCurve,
      ),
    },
    styleDna: {
      pov: clampText('第三人称限知视角，紧贴主角的感官与判断，关键抉择处允许短促内心独白。', LIMITS.pov),
      sentenceRhythm: clampText(
        '短句推进动作与冲突，长句只用于情绪落点与环境定调；平均每 3–4 句安排一次信息增量或情绪转折。',
        LIMITS.sentenceRhythm,
      ),
      dialogueRatio: clampText(
        '对话约占 35%–45%，以短句交锋承载信息与压迫感，避免寒暄式空转对话。',
        LIMITS.dialogueRatio,
      ),
      emotionalTone: clampText(
        '克制中带压迫感，情绪在压抑与释放之间交替，避免全程高声呐喊。',
        LIMITS.emotionalTone,
      ),
      signatureTechniques: [
        '以具体动作替代情绪形容词',
        '用环境细节映射人物处境',
        '章末以未完成动作或未知信息收束',
      ],
      forbiddenCliches: [
        '禁止「嘴角勾起一抹弧度」式笑容',
        '禁止「空气仿佛凝固」式氛围套话',
        '禁止「众人倒吸一口凉气」式群像反应',
        '禁止大段设定说明代替场景推进',
      ],
    },
    conflictPattern: {
      coreLoop: clampText(
        '轻视 → 压制 → 反打 → 升级：主角先被低估，冲突升级为具体损失，再以有限代价完成反打，最后引出更高层级的对手。',
        LIMITS.coreLoop,
      ),
      hookDensity: clampText(
        '每章 2–3 个钩子：开篇 300 字一个处境钩子，中段一个信息钩子，章末一个危机或反转钩子。',
        LIMITS.hookDensity,
      ),
      payoffStyle: clampText(
        '小爽点每章兑现一次，中等兑现每 3 章一次，大兑现放在阶段高潮；兑现前必须先让读者看到明确代价。',
        LIMITS.payoffStyle,
      ),
      cliffhangerFormula: clampText(
        '章末公式：在主角刚取得进展时，引入一个与既有信息冲突的新事实，让下一步行动变成两难选择。',
        LIMITS.cliffhangerFormula,
      ),
    },
    characterArchetypes: [
      {
        roleType: '被低估的起步者',
        traits: '资源匮乏但观察力强，习惯用细节判断局势，出手前先确认代价。',
        dynamicWithProtagonist: '与主角形成同侪竞合，既是最早的盟友也是最近的镜子。',
      },
      {
        roleType: '伪善的仲裁者',
        traits: '掌握规则解释权，以公正之名行压制之实，从不亲自下场。',
        dynamicWithProtagonist: '阶段性主要阻力，通过制定规则迫使主角在劣势条件下证明自己。',
      },
    ],
    promptDirective: clampText(
      `请以${platformLabel}的${genre}节奏写作：开篇 300 字内抛出具体困境与代价；每章 2–3 个钩子，章末用未完成动作或新信息收束；冲突按「轻视 → 压制 → 反打 → 升级」循环推进；小爽点每章兑现一次且必须先展示代价；采用第三人称限知视角与短句推进；对话占比 35%–45%；禁止模板化笑容、氛围套话与设定倾倒；人物只保留功能位差异，所有专有名词必须原创。`,
      LIMITS.promptDirective,
    ),
  };
}

/** 保证兜底蓝图 100% 通过共享契约（防御性极小兜底）。 */
function safeFallbackBlueprint(fallback: DeconstructParseFallback): ReferenceBlueprintData {
  const blueprint = buildFallbackBlueprint(fallback);
  const parsed = referenceBlueprintDataSchema.safeParse(blueprint);
  if (parsed.success) return parsed.data;

  const minimal = {
    goldenThreeChapters: {
      openingHook: '',
      chapter1Goal: '',
      chapter2Goal: '',
      chapter3Goal: '',
      pacingCurve: '',
    },
    styleDna: {
      pov: '',
      sentenceRhythm: '',
      dialogueRatio: '',
      emotionalTone: '',
      signatureTechniques: [],
      forbiddenCliches: [],
    },
    conflictPattern: {
      coreLoop: '',
      hookDensity: '',
      payoffStyle: '',
      cliffhangerFormula: '',
    },
    characterArchetypes: [],
    promptDirective: '保持原创：只借鉴节奏与文风规律，严禁照搬任何参考作品的人名、专有名词与桥段。',
  };
  return referenceBlueprintDataSchema.parse(minimal);
}

/** 读取蓝图载荷（兼容包在 `blueprint` / `data` 键下，或顶层直接返回字段）。 */
function resolveBlueprintCandidate(payload: Record<string, unknown>): Record<string, unknown> | null {
  for (const key of ['blueprint', 'data', 'result'] as const) {
    const nested = payload[key];
    if (isRecord(nested)) return nested;
  }

  const isBlueprintShaped = [
    'goldenThreeChapters',
    'golden_three_chapters',
    'styleDna',
    'style_dna',
    'conflictPattern',
    'conflict_pattern',
    'characterArchetypes',
    'character_archetypes',
    'promptDirective',
    'prompt_directive',
  ].some((key) => payload[key] !== undefined);

  return isBlueprintShaped ? payload : null;
}

/**
 * 把已解析的蓝图载荷归一化为合法 `ReferenceBlueprintData`。
 * 任何字段缺失、类型错误或超长都会确定性回落 / 截断，最终必然通过共享契约。
 */
function normalizeBlueprint(
  candidate: Record<string, unknown>,
  fallback: DeconstructParseFallback,
): ReferenceBlueprintData {
  const defaults = safeFallbackBlueprint(fallback);

  const golden = isRecord(readKey(candidate, ['goldenThreeChapters', 'golden_three_chapters']))
    ? (readKey(candidate, ['goldenThreeChapters', 'golden_three_chapters']) as Record<string, unknown>)
    : {};
  const style = isRecord(readKey(candidate, ['styleDna', 'style_dna', 'styleDNA', 'style']))
    ? (readKey(candidate, ['styleDna', 'style_dna', 'styleDNA', 'style']) as Record<string, unknown>)
    : {};
  const conflict = isRecord(readKey(candidate, ['conflictPattern', 'conflict_pattern', 'conflict']))
    ? (readKey(candidate, ['conflictPattern', 'conflict_pattern', 'conflict']) as Record<string, unknown>)
    : {};

  const blueprint: ReferenceBlueprintData = {
    goldenThreeChapters: {
      openingHook: pickText(golden['openingHook'], defaults.goldenThreeChapters.openingHook, LIMITS.openingHook),
      chapter1Goal: pickText(golden['chapter1Goal'], defaults.goldenThreeChapters.chapter1Goal, LIMITS.chapterGoal),
      chapter2Goal: pickText(golden['chapter2Goal'], defaults.goldenThreeChapters.chapter2Goal, LIMITS.chapterGoal),
      chapter3Goal: pickText(golden['chapter3Goal'], defaults.goldenThreeChapters.chapter3Goal, LIMITS.chapterGoal),
      pacingCurve: pickText(golden['pacingCurve'], defaults.goldenThreeChapters.pacingCurve, LIMITS.pacingCurve),
    },
    styleDna: {
      pov: pickText(style['pov'], defaults.styleDna.pov, LIMITS.pov),
      sentenceRhythm: pickText(style['sentenceRhythm'], defaults.styleDna.sentenceRhythm, LIMITS.sentenceRhythm),
      dialogueRatio: pickText(style['dialogueRatio'], defaults.styleDna.dialogueRatio, LIMITS.dialogueRatio),
      emotionalTone: pickText(style['emotionalTone'], defaults.styleDna.emotionalTone, LIMITS.emotionalTone),
      signatureTechniques: pickList(
        readKey(style, ['signatureTechniques', 'signature_techniques', 'techniques']),
        defaults.styleDna.signatureTechniques,
        LIMITS.styleItems,
        LIMITS.styleItem,
      ),
      forbiddenCliches: pickList(
        readKey(style, ['forbiddenCliches', 'forbidden_cliches', 'cliches', 'forbidden']),
        defaults.styleDna.forbiddenCliches,
        LIMITS.styleItems,
        LIMITS.styleItem,
      ),
    },
    conflictPattern: {
      coreLoop: pickText(conflict['coreLoop'], defaults.conflictPattern.coreLoop, LIMITS.coreLoop),
      hookDensity: pickText(conflict['hookDensity'], defaults.conflictPattern.hookDensity, LIMITS.hookDensity),
      payoffStyle: pickText(conflict['payoffStyle'], defaults.conflictPattern.payoffStyle, LIMITS.payoffStyle),
      cliffhangerFormula: pickText(
        conflict['cliffhangerFormula'],
        defaults.conflictPattern.cliffhangerFormula,
        LIMITS.cliffhangerFormula,
      ),
    },
    characterArchetypes: (() => {
      const archetypes = normalizeArchetypes(
        readKey(candidate, ['characterArchetypes', 'character_archetypes', 'characters']),
      );
      return archetypes.length > 0 ? archetypes : defaults.characterArchetypes;
    })(),
    promptDirective: pickText(
      readKey(candidate, ['promptDirective', 'prompt_directive', 'directive']),
      defaults.promptDirective,
      LIMITS.promptDirective,
    ),
  };

  const parsed = referenceBlueprintDataSchema.safeParse(blueprint);
  return parsed.success ? parsed.data : defaults;
}

/* -------------------------------------------------------------------------- */
/*                              结构化产出解析                                 */
/* -------------------------------------------------------------------------- */

/** 兜底摘要：仅使用书名与平台风味，不引用原著正文。 */
function buildFallbackSummary(fallback: DeconstructParseFallback): string {
  const platformLabel = REFERENCE_PLATFORM_LABELS[fallback.platform] ?? '通用/其他';
  const genre = fallback.genre?.trim();
  const genrePart = genre ? `「${clampText(genre, 80)}」题材` : '该题材';
  return clampText(
    `《${clampText(fallback.title, 200) || '参考作品'}》（${platformLabel}）拆书总览：本次未获得可用的结构化拆书结果，已按${genrePart}通用节奏规律生成兜底蓝图，可人工精调后再绑定使用。`,
    LIMITS.summary,
  );
}

/**
 * 容错解析拆书模型返回的文本。
 *
 * 解析顺序：
 * 1. 剥离 Markdown 代码块后整体 `JSON.parse`；
 * 2. 花括号配平扫描抽取首个完整 JSON 对象再解析（应对夹杂说明文本 / 多个对象）；
 * 3. 兼容 `blueprint` 包裹与顶层直接返回 `goldenThreeChapters` 两种形态；
 * 4. 完全无法解析时确定性降级：原文精简保留到 `summary` 与 `promptDirective`，
 *    其余字段用元信息兜底蓝图填充。
 *
 * **任何情况下都不会抛异常**，返回值保证通过 `referenceBlueprintDataSchema.parse`。
 */
export function parseDeconstructOutput(
  rawText: string,
  fallback: DeconstructParseFallback,
): ParsedDeconstructOutput {
  const source = typeof rawText === 'string' ? rawText : '';
  const cleaned = normalizeWhitespace(stripCodeFences(source));
  const payload = extractPayload(source);
  const defaults = safeFallbackBlueprint(fallback);

  if (isRecord(payload)) {
    const candidate = resolveBlueprintCandidate(payload);
    if (candidate) {
      const summary =
        pickText(payload['summary'], '', LIMITS.summary) ||
        pickText(candidate['summary'], '', LIMITS.summary) ||
        buildFallbackSummary(fallback);
      return {
        summary: clampText(summary, LIMITS.summary),
        blueprint: normalizeBlueprint(candidate, fallback),
      };
    }
  }

  // 纯文本确定性降级：绝不抛异常，且保留模型原文的可用信息。
  const summary = clampText(cleaned, LIMITS.summary) || buildFallbackSummary(fallback);
  const directiveSource = clampText(cleaned, LIMITS.promptDirective);
  const blueprint: ReferenceBlueprintData = {
    ...defaults,
    promptDirective: directiveSource || defaults.promptDirective,
  };

  const parsed = referenceBlueprintDataSchema.safeParse(blueprint);
  return {
    summary,
    blueprint: parsed.success ? parsed.data : defaults,
  };
}
