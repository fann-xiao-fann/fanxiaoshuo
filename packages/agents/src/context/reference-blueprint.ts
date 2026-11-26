import {
  REFERENCE_PLATFORM_LABELS,
  type ReferenceBlueprintData,
  type ReferencePlatform,
} from '@fanxiaoshuo/shared';

/**
 * 参考拆书蓝图 → 写作上下文分段的渲染器。
 *
 * 所有权：`packages/agents`（无数据库 / 无 AI SDK / 无 Mastra 依赖的纯函数）。
 * 同时服务于章内 AI 上下文组装（`assembleChapterContext` 的 `reference-blueprint` 分段）
 * 与批量流水线的 `showrunner` 拆细纲提示词，保证「同一个蓝图 → 同一套文字规则」。
 *
 * 输出为**分段正文**（不含 `## 参考拆书蓝图` 标题）：章内上下文由组装器补标题并做预算裁剪，
 * 批量流水线提示词则用 `【参考拆书蓝图】` 分节包裹。
 */

/** 作品已绑定（或即将注入）的参考拆书蓝图。 */
export interface ContextReferenceBlueprintInput {
  /** 蓝图名称（用户可编辑，默认取参考书名；仅作标识，不进入正文指令） */
  readonly title: string;
  readonly platformFlavor: ReferencePlatform;
  readonly genre?: string;
  /** 拆书总览（仅用于理解参考作品的市场定位，不作为正文指令） */
  readonly summary?: string;
  readonly blueprint: ReferenceBlueprintData;
}

/* -------------------------------------------------------------------------- */
/*                                  渲染上限                                   */
/* -------------------------------------------------------------------------- */

/** 摘要渲染上限（控制上下文体积，完整摘要仍保留在蓝图库中）。 */
const MAX_SUMMARY_CHARS = 600;

/** 单条列表项渲染条数上限（与共享契约上限一致，超出部分已被契约截断）。 */
const MAX_STYLE_ITEMS = 12;

/** 人物原型渲染条数上限（与共享契约上限一致）。 */
const MAX_ARCHETYPE_ITEMS = 8;

/* -------------------------------------------------------------------------- */
/*                                文本读取工具                                 */
/* -------------------------------------------------------------------------- */

/** 判断是否为普通对象（排除数组与 null）。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 以对象视图读取蓝图层级（兼容历史 JSON 字段缺失或类型异常）。 */
function asRecord(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

/** 读取非空字符串字段。 */
function readText(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return '';
}

/** 读取字符串数组字段（丢弃非字符串与空白项）。 */
function readList(record: Record<string, unknown>, key: string, maxItems = MAX_STYLE_ITEMS): string[] {
  const raw = record[key];
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((entry): entry is string => typeof entry === 'string')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
    .slice(0, maxItems);
}

/** 取文本头部指定字数（按码点计）。 */
function headOf(text: string, maxChars: number): string {
  const chars = Array.from(text);
  if (chars.length <= maxChars) return text;
  return `${chars.slice(0, maxChars).join('')}…`;
}

/* -------------------------------------------------------------------------- */
/*                                分段渲染                                     */
/* -------------------------------------------------------------------------- */

/**
 * 把蓝图渲染为可注入提示词的正文分段。
 *
 * 渲染内容固定包含：原创性护栏 → 参考作品与平台风味 → 黄金三章节奏 → 文风 DNA
 * （含禁用套话）→ 冲突循环公式 → 人物原型 → `promptDirective` 风格执行指令。
 * 空字段自动跳过，绝不输出空标题行。
 */
export function formatReferenceBlueprintSection(input: ContextReferenceBlueprintInput): string {
  const root = asRecord(input.blueprint);
  const golden = asRecord(root['goldenThreeChapters']);
  const style = asRecord(root['styleDna']);
  const conflict = asRecord(root['conflictPattern']);

  const platformLabel =
    REFERENCE_PLATFORM_LABELS[input.platformFlavor] ?? input.platformFlavor;
  const blueprintTitle = input.title.trim() || '（未命名蓝图）';
  const genre = input.genre?.trim() ?? '';
  const summary = input.summary?.trim() ?? '';

  const lines: string[] = [
    '【原创性硬性护栏】本蓝图只提供节奏曲线、钩子密度、冲突循环与文风手法；严禁照搬原著人名、专有地名/功法名、原文句子或具体桥段，所有专有名词必须原创。',
    '',
    `【参考作品标识】《${blueprintTitle}》（${platformLabel}${genre ? ` · ${genre}` : ''}）`,
  ];

  if (summary) {
    lines.push(`【拆书摘要（仅用于理解市场定位，禁止复述剧情）】${headOf(summary, MAX_SUMMARY_CHARS)}`);
  }

  const goldenLines: string[] = [];
  const goldenFields: readonly (readonly [string, string])[] = [
    ['开篇钩子', readText(golden, 'openingHook')],
    ['第一章目标', readText(golden, 'chapter1Goal')],
    ['第二章目标', readText(golden, 'chapter2Goal')],
    ['第三章目标', readText(golden, 'chapter3Goal')],
    ['三章节奏曲线', readText(golden, 'pacingCurve')],
  ];
  for (const [label, value] of goldenFields) {
    if (value) goldenLines.push(`- ${label}：${value}`);
  }
  if (goldenLines.length > 0) {
    lines.push('', '【黄金三章节奏】', ...goldenLines);
  }

  const styleLines: string[] = [];
  const styleFields: readonly (readonly [string, string])[] = [
    ['叙事视角', readText(style, 'pov')],
    ['句式节奏', readText(style, 'sentenceRhythm')],
    ['对话占比', readText(style, 'dialogueRatio')],
    ['情绪基调', readText(style, 'emotionalTone')],
  ];
  for (const [label, value] of styleFields) {
    if (value) styleLines.push(`- ${label}：${value}`);
  }

  const techniques = readList(style, 'signatureTechniques');
  if (techniques.length > 0) {
    styleLines.push(`- 标志性手法：${techniques.join('；')}`);
  }

  const forbiddenCliches = readList(style, 'forbiddenCliches');
  if (forbiddenCliches.length > 0) {
    styleLines.push(`- 禁用套话（严禁出现）：${forbiddenCliches.join('；')}`);
  }
  if (styleLines.length > 0) {
    lines.push('', '【文风 DNA】', ...styleLines);
  }

  const conflictLines: string[] = [];
  const conflictFields: readonly (readonly [string, string])[] = [
    ['核心冲突循环', readText(conflict, 'coreLoop')],
    ['钩子密度', readText(conflict, 'hookDensity')],
    ['爽点兑现节奏', readText(conflict, 'payoffStyle')],
    ['章末悬念公式', readText(conflict, 'cliffhangerFormula')],
  ];
  for (const [label, value] of conflictFields) {
    if (value) conflictLines.push(`- ${label}：${value}`);
  }
  if (conflictLines.length > 0) {
    lines.push('', '【冲突循环公式】', ...conflictLines);
  }

  const archetypes = Array.isArray(root['characterArchetypes']) ? root['characterArchetypes'] : [];
  const archetypeLines: string[] = [];
  for (const entry of archetypes) {
    if (archetypeLines.length >= MAX_ARCHETYPE_ITEMS) break;
    const record = asRecord(entry);
    const roleType = readText(record, 'roleType');
    const traits = readText(record, 'traits');
    const dynamicWithProtagonist = readText(record, 'dynamicWithProtagonist');
    if (!roleType && !traits && !dynamicWithProtagonist) continue;

    const parts: string[] = [roleType || '功能位原型'];
    if (traits) parts.push(`特征：${traits}`);
    if (dynamicWithProtagonist) parts.push(`与主角关系：${dynamicWithProtagonist}`);
    archetypeLines.push(`- ${parts.join('｜')}`);
  }
  if (archetypeLines.length > 0) {
    lines.push('', '【人物原型（只借用功能位，禁止沿用原著姓名）】', ...archetypeLines);
  }

  const promptDirective = readText(root, 'promptDirective');
  if (promptDirective) {
    lines.push('', '【风格执行指令（写作时必须遵守）】', promptDirective);
  }

  return lines.join('\n');
}
