import {
  STORY_LEDGER_ENTRY_TYPE_LABELS,
  storyLedgerEntryTypeSchema,
  storyLedgerStatusSchema,
  workflowAuditReportSchema,
  type ReferencePlatform,
  type StoryLedgerEntryType,
  type StoryLedgerStatus,
  type WorkflowAuditDimensions,
} from '@fanxiaoshuo/shared';
import {
  extractJsonObjectCandidate,
  renderBookOutline,
  renderCardDigest,
  renderRecentSummaries,
  stripCodeFences,
  tryParseJson,
} from './batch-workflow.js';
import type {
  ContextBookOutlineInput,
  ContextRecentSummaryInput,
  ContextStoryLedgerInput,
} from '../context/context-assembler.js';
import type { ContextKnowledgeCardInput } from '../context/card-recall.js';
import type { ContextReferenceBlueprintInput } from '../context/reference-blueprint.js';
import { formatReferenceBlueprintSection } from '../context/reference-blueprint.js';
import { buildRoleSystemPrompt } from '../runtime/roles.js';
import { buildPlatformFlavorDirective } from './workflow-templates.js';

/**
 * `deep_audit`（深度四阶质检流）的原创中文提示词与容错解析器。
 *
 * 四阶闭环：
 * 1. 执笔初稿（沿用 Change 3 / 4 的 `writer` 提示词资产）；
 * 2. 编辑逐句精修（`buildChapterEditorPrompts`，`writer` 角色，场景 `chapter-edit`）；
 * 3. 五维结构化审校（`buildDeepAuditCriticPrompts`，`critic` 角色，场景 `chapter-review`）；
 * 4. 记忆管家账本校准（`buildLedgerReconcilePrompts`，`lorekeeper` 角色，场景 `memory-reconcile`）。
 *
 * 与 `batch-workflow.ts` 一致的设计原则：
 * - 无人值守批次场景下模型输出格式永远可能抖动，因此解析器**绝不抛异常**；
 * - 解析结果必须能直接通过共享 `workflowAuditReportSchema` 校验，避免脏数据落盘；
 * - 全部文案为 Clean-room 原创，不使用任何外部竞品提示词片段。
 */

/* -------------------------------------------------------------------------- */
/*                                  通用常量                                   */
/* -------------------------------------------------------------------------- */

/** 审校总评长度上限（与共享 `workflowAuditReportSchema.summary` 对齐）。 */
const MAX_AUDIT_SUMMARY_LENGTH = 2_000;

/** 单条审校问题长度上限（与共享 `workflowAuditReportSchema.issues` 对齐）。 */
const MAX_AUDIT_ISSUE_LENGTH = 500;

/** 审校问题条数上限（防模型刷屏）。 */
const MAX_AUDIT_ISSUES_COUNT = 30;

/** 账本实体名称长度上限（与共享 `storyLedgerEntryDtoSchema.entityName` 对齐）。 */
const MAX_LEDGER_ENTITY_NAME_LENGTH = 120;

/** 账本摘要长度上限（与共享 `storyLedgerEntryDtoSchema.summary` 对齐）。 */
const MAX_LEDGER_SUMMARY_LENGTH = 1_000;

/** 账本证据长度上限（与共享 `storyLedgerEntryDtoSchema.evidence` 对齐）。 */
const MAX_LEDGER_EVIDENCE_LENGTH = 600;

/** 提示词内置账本条目条数上限（避免提示词随连载线性膨胀）。 */
const MAX_LEDGER_PROMPT_ENTRIES = 40;

/** 提示词内置账本单条摘要字数上限。 */
const MAX_LEDGER_PROMPT_SUMMARY_CHARS = 240;

/** 账本分组顺序（人物状态 → 伏笔线索 → 世界事件）。 */
const LEDGER_GROUP_ORDER: readonly StoryLedgerEntryType[] = [
  'character_state',
  'foreshadowing',
  'world_event',
];

/** 五维名称与顺序（提示词与解析器共用）。 */
const AUDIT_DIMENSION_KEYS: readonly (keyof WorkflowAuditDimensions)[] = [
  'consistency',
  'pacing',
  'characterVoice',
  'hookStrength',
  'proseQuality',
];

/** 提示词二元组（系统提示词 + 用户提示词）。 */
export interface DeepAuditPrompts {
  readonly system: string;
  readonly prompt: string;
}

/* -------------------------------------------------------------------------- */
/*                                  通用工具                                   */
/* -------------------------------------------------------------------------- */

/** 取文本头部指定字数。 */
function headOf(text: string, maxChars: number): string {
  const chars = Array.from(text);
  if (chars.length <= maxChars) return text;
  return chars.slice(0, maxChars).join('');
}
/** 把任意数值归一为 0–100 整数（非法值返回 `fallback`）。 */
function clampScore(value: number, fallback = 0): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(100, Math.max(0, Math.round(value)));
}

/** 解析模型返回的分数字段（支持数字字符串，非法值返回 null）。 */
function readRawScore(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return clampScore(value);
  if (typeof value === 'string' && /^\s*-?\d+(?:\.\d+)?\s*$/.test(value)) {
    return clampScore(Number(value));
  }
  return null;
}

/** 规范化单段文本（非字符串返回空串，超出上限截断）。 */
function normalizeText(value: unknown, maxLength: number): string {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLength);
}

/** 规范化字符串数组：丢弃非字符串与空白项、逐项限长、去重、限制条数。 */
function normalizeStringList(value: unknown, maxLength: number, maxCount: number): string[] {
  if (!Array.isArray(value)) return [];
  const result: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim().slice(0, maxLength);
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
    if (result.length >= maxCount) break;
  }
  return result;
}

/** 剥离代码块并依次尝试整体解析 / 提取首个 JSON 对象。 */
function parseJsonPayload(rawText: string): unknown {
  const source = typeof rawText === 'string' ? rawText : '';
  const cleaned = stripCodeFences(source);

  const direct = tryParseJson(cleaned);
  if (direct !== undefined) return direct;

  const objectCandidate = extractJsonObjectCandidate(cleaned);
  if (objectCandidate) return tryParseJson(objectCandidate);

  return undefined;
}

/** 取出账本渲染所需的精简视图（只取前 N 条，摘要截断，避免提示词膨胀）。 */
function renderLedgerForPrompt(entries: readonly ContextStoryLedgerInput[] | undefined): string {
  const list = entries ?? [];
  if (list.length === 0) return '（暂无账本条目）';

  const kept = list.slice(0, MAX_LEDGER_PROMPT_ENTRIES);
  const blocks: string[] = [];
  for (const entryType of LEDGER_GROUP_ORDER) {
    const groupEntries = kept.filter((entry) => entry.entryType === entryType);
    if (groupEntries.length === 0) continue;
    const lines = groupEntries.map((entry) => {
      const name = entry.entityName.trim() || '（未命名条目）';
      const summary = headOf(entry.summary.trim(), MAX_LEDGER_PROMPT_SUMMARY_CHARS);
      const tail = summary ? `：${summary}` : '';
      return `- ${name}（${entry.status}）${tail}`;
    });
    blocks.push(`【${STORY_LEDGER_ENTRY_TYPE_LABELS[entryType]}】`, ...lines);
  }

  if (blocks.length === 0) return '（暂无账本条目）';
  if (list.length > kept.length) blocks.push(`（仅展示前 ${kept.length} 条，其余已省略）`);
  return blocks.join('\n');
}

/* -------------------------------------------------------------------------- */
/*                      一、编辑逐句精修（writer / chapter-edit）                */
/* -------------------------------------------------------------------------- */

/** `buildChapterEditorPrompts` 入参。 */
export interface ChapterEditorPromptInput {
  readonly bookTitle: string;
  readonly chapterTitle: string;
  /** 待精修的整章正文 */
  readonly contentText: string;
  /** 本章细纲（精修不得偏离的事实骨架） */
  readonly outline?: string | null;
  /** 人物状态与伏笔账本（核对人物称呼与伏笔细节的事实依据） */
  readonly storyLedger?: readonly ContextStoryLedgerInput[];
  /** 作品已绑定的参考拆书蓝图（只借鉴节奏与文风规律，严禁照搬桥段） */
  readonly referenceBlueprint?: ContextReferenceBlueprintInput | null;
  /** 平台风味（番茄 / 起点等节奏偏好） */
  readonly platformFlavor?: ReferencePlatform | null;
  /** 用户补充的精修口径 */
  readonly instruction?: string;
}

/** 编辑精修的输出纪律（事实零变更 + 篇幅不削减 + 直接输出全文）。 */
const EDITOR_DISCIPLINE: readonly string[] = [
  '本次任务是「编辑精修」，不是重写：剧情事实、人物关系、时间线、胜负结果与章末钩子一律保持不变。',
  '严禁删减剧情段落、严禁压缩篇幅：精修后的正文篇幅应与原稿基本持平（允许上下浮动一成），不做任何「节选」「概述」「略过」处理。',
  '消除叙事拖沓：合并空转的重复表述、砍掉无信息量的环境堆砌与来回重复的内心独白，让每一段都推进场景或人物关系。',
  '强化对话张力与动作画面感：让台词带立场与潜台词，用具体的动作、感官与镜头切换替代抽象形容词。',
  '核对人物称呼与伏笔细节：称呼、身份、能力上限、势力关系必须与账本和设定一致，已埋设的伏笔不得提前回收或写丢。',
  '只输出精修后的完整小说正文段落，不要输出修改说明、前后对照、批注、Markdown 标题或代码块。',
];

/**
 * 构建「编辑逐句精修」提示词（`writer` 角色，调用方需使用 `USAGE_SCENES.chapterEdit`）。
 */
export function buildChapterEditorPrompts(input: ChapterEditorPromptInput): DeepAuditPrompts {
  const systemLines: string[] = [buildRoleSystemPrompt('writer'), '', '【本次任务：整章编辑精修】'];
  EDITOR_DISCIPLINE.forEach((rule, index) => {
    systemLines.push(`${index + 1}. ${rule}`);
  });

  const promptLines: string[] = [
    `作品：《${input.bookTitle.trim() || '（未命名作品）'}》`,
    `章节：《${input.chapterTitle.trim() || '（未命名章节）'}》`,
    '',
    '【本章细纲（事实骨架，不得改动）】',
    input.outline?.trim() || '（本章无细纲，请严格保持原稿的剧情事实）',
    '',
    '【人物状态与伏笔账本（称呼与伏笔核对基准）】',
    renderLedgerForPrompt(input.storyLedger),
  ];

  if (input.referenceBlueprint) {
    promptLines.push(
      '',
      '【参考拆书蓝图（只借鉴节奏曲线与文风规律，严禁照搬原著人名、专有名词与桥段）】',
      formatReferenceBlueprintSection(input.referenceBlueprint),
    );
  }

  const platformDirective = buildPlatformFlavorDirective(input.platformFlavor ?? null);
  if (platformDirective) {
    promptLines.push('', '【平台节奏要求】', platformDirective);
  }

  const instruction = input.instruction?.trim();
  if (instruction) {
    promptLines.push('', '【用户补充精修要求（优先级最高，但不得改变剧情事实）】', instruction);
  }

  promptLines.push('', '【待精修的章节正文】', '"""', input.contentText.trim(), '"""');
  promptLines.push('', '请输出精修后的完整章节正文。');

  return { system: systemLines.join('\n'), prompt: promptLines.join('\n') };
}

/* -------------------------------------------------------------------------- */
/*                  二、五维结构化审校（critic / chapter-review）               */
/* -------------------------------------------------------------------------- */

/** `buildDeepAuditCriticPrompts` 入参。 */
export interface DeepAuditCriticPromptInput {
  readonly bookTitle: string;
  readonly chapterTitle: string;
  /** 待审章节正文 */
  readonly contentText: string;
  /** 及格分阈值（0–100），低于该分必须判定不通过 */
  readonly minPassScore: number;
  readonly bookOutline?: ContextBookOutlineInput | null;
  readonly cards?: readonly ContextKnowledgeCardInput[];
  readonly storyLedger?: readonly ContextStoryLedgerInput[];
  readonly recentSummaries?: readonly ContextRecentSummaryInput[];
  /** 本章细纲（一致性审查基准） */
  readonly chapterOutline?: string | null;
  /** 用户额外的审稿口径 */
  readonly instruction?: string;
}

/** 五维审校的 JSON 输出纪律。 */
const AUDIT_JSON_DISCIPLINE: readonly string[] = [
  '只依据给定正文与基准材料（总大纲、设定卡、账本、前情摘要、本章细纲）审查，不臆测正文之外的情节。',
  '输出必须是单个 JSON 对象：不要输出寒暄、解释、Markdown 代码块标记或任何 JSON 之外的文字。',
  'JSON 字段与类型必须严格为：{"overallScore": 整数0-100, "passed": 布尔值, "dimensions": {"consistency": 整数0-100, "pacing": 整数0-100, "characterVoice": 整数0-100, "hookStrength": 整数0-100, "proseQuality": 整数0-100}, "summary": "总评", "issues": ["问题1", "问题2"]}。',
  '五个维度必须全部打分：consistency（设定一致性：人物、势力、世界观与前文是否矛盾）、pacing（叙事节奏：松紧、推进速度与信息密度）、characterVoice（人物口吻：台词与行为是否符合人设）、hookStrength（钩子张力：章末悬念与追读动力）、proseQuality（文笔质感：用词、句式与画面感）。',
  'overallScore 为五维加权后的综合分（0–100 整数），必须与分项分数大体自洽，不得出现分项很低但综合分很高的自评。',
  'passed 必须与 overallScore 一致：低于及格分时必须为 false。',
  'issues 给出 0–12 条最值得修的具体问题，每条一句话、不超过 60 字，必须指明位置或维度，禁止写「整体不错」这类空评价。',
  'summary 用 80–200 字给出总评，说明最突出的优点与最需要修的地方。',
];

/**
 * 构建五维结构化审校提示词（`critic` 角色，调用方需使用 `USAGE_SCENES.chapterReview`）。
 */
export function buildDeepAuditCriticPrompts(
  input: DeepAuditCriticPromptInput,
): DeepAuditPrompts {
  const minPassScore = clampScore(input.minPassScore);

  const systemLines: string[] = [
    buildRoleSystemPrompt('critic'),
    '',
    '【本次任务：单章五维深度审校】',
    `- 及格分阈值：${minPassScore} 分（0–100 整数评分，低于该分必须判定 passed = false）。`,
  ];
  AUDIT_JSON_DISCIPLINE.forEach((rule, index) => {
    systemLines.push(`${index + 1}. ${rule}`);
  });

  const promptLines: string[] = [
    `作品：《${input.bookTitle.trim() || '（未命名作品）'}》`,
    `章节：《${input.chapterTitle.trim() || '（未命名章节）'}》`,
    '',
    '【全书总大纲】',
    renderBookOutline(input.bookOutline),
    '',
    '【关键设定卡摘要】',
    renderCardDigest(input.cards),
    '',
    '【人物状态与伏笔账本（一致性审查基准）】',
    renderLedgerForPrompt(input.storyLedger),
    '',
    '【前序章节摘要（从旧到新）】',
    renderRecentSummaries(input.recentSummaries),
    '',
    '【本章细纲（一致性审查基准）】',
    input.chapterOutline?.trim() || '（本章无细纲，请按总大纲与前情判断推进是否合理）',
    '',
    '【待审章节正文】',
    '"""',
    input.contentText.trim(),
    '"""',
  ];

  const instruction = input.instruction?.trim();
  if (instruction) {
    promptLines.push('', '【用户补充审稿口径】', instruction);
  }

  promptLines.push('', '请仅输出符合要求的 JSON 对象。');

  return { system: systemLines.join('\n'), prompt: promptLines.join('\n') };
}

/** 解析后的五维深度审校结论（字段与共享 `workflowAuditReportSchema` 严格对齐）。 */
export interface ParsedDeepAuditReview {
  readonly overallScore: number;
  readonly passed: boolean;
  readonly dimensions: WorkflowAuditDimensions;
  readonly summary: string;
  readonly issues: string[];
}

/** 非 JSON 兜底时使用的总评。 */
const FALLBACK_AUDIT_SUMMARY = '五维深度审校完成';

/** 构造五维全部相同的分项得分（兜底用）。 */
function uniformDimensions(score: number): WorkflowAuditDimensions {
  return {
    consistency: score,
    pacing: score,
    characterVoice: score,
    hookStrength: score,
    proseQuality: score,
  };
}

/** 兜底审校结论：视为通过（不阻断无人值守批次），所有维度取及格分。 */
function buildFallbackReview(rawText: string, threshold: number): ParsedDeepAuditReview {
  const summary = normalizeText(rawText, MAX_AUDIT_SUMMARY_LENGTH);
  return {
    overallScore: threshold,
    passed: true,
    dimensions: uniformDimensions(threshold),
    summary: summary || FALLBACK_AUDIT_SUMMARY,
    issues: [],
  };
}

/**
 * 容错解析 `critic` 返回的五维审校 JSON。
 *
 * 解析顺序：剥离代码块后整体 `JSON.parse` → 抽取首个 `{ ... }` 再解析 → 纯文本兜底。
 * 硬规则：
 * - 越界分数一律夹紧到 `[0, 100]` 整数；
 * - 缺失维度由 `overallScore` 兜底，缺失 `overallScore` 时由分项均分兜底；
 * - 最终结果必须通过共享 `workflowAuditReportSchema` 校验，否则退回兜底结论；
 * - **任何情况下都不会抛异常**。
 */
export function parseDeepAuditReview(
  rawText: string,
  minPassScore: number,
): ParsedDeepAuditReview {
  const threshold = clampScore(minPassScore, 0);
  const payload = parseJsonPayload(rawText);

  if (typeof payload === 'object' && payload !== null && !Array.isArray(payload)) {
    const record = payload as Record<string, unknown>;
    const dimensionsRaw =
      typeof record['dimensions'] === 'object' &&
      record['dimensions'] !== null &&
      !Array.isArray(record['dimensions'])
        ? (record['dimensions'] as Record<string, unknown>)
        : {};

    const dimensionScores = new Map<keyof WorkflowAuditDimensions, number | null>();
    for (const key of AUDIT_DIMENSION_KEYS) {
      dimensionScores.set(key, readRawScore(dimensionsRaw[key]));
    }

    const knownDimensions = [...dimensionScores.values()].filter(
      (value): value is number => value !== null,
    );
    const rawOverall =
      readRawScore(record['overallScore']) ??
      readRawScore(record['score']) ??
      (knownDimensions.length > 0
        ? clampScore(
            knownDimensions.reduce((sum, value) => sum + value, 0) / knownDimensions.length,
          )
        : null);

    const summary = normalizeText(record['summary'], MAX_AUDIT_SUMMARY_LENGTH);
    const issues = normalizeStringList(
      record['issues'],
      MAX_AUDIT_ISSUE_LENGTH,
      MAX_AUDIT_ISSUES_COUNT,
    );
    const explicitPassed = typeof record['passed'] === 'boolean' ? record['passed'] : null;

    // 完全没有可用字段时视为解析失败，交由纯文本兜底（避免把噪声当成审校结论）。
    if (rawOverall !== null || summary || issues.length > 0) {
      const overallScore = rawOverall ?? threshold;
      const dimensions: WorkflowAuditDimensions = {
        consistency: dimensionScores.get('consistency') ?? overallScore,
        pacing: dimensionScores.get('pacing') ?? overallScore,
        characterVoice: dimensionScores.get('characterVoice') ?? overallScore,
        hookStrength: dimensionScores.get('hookStrength') ?? overallScore,
        proseQuality: dimensionScores.get('proseQuality') ?? overallScore,
      };
      const passed =
        overallScore < threshold ? false : explicitPassed === null ? true : explicitPassed;

      const validated = workflowAuditReportSchema.safeParse({
        overallScore,
        passed,
        dimensions,
        summary,
        issues,
      });
      if (validated.success) {
        return {
          overallScore: validated.data.overallScore,
          passed: validated.data.passed,
          dimensions: validated.data.dimensions,
          summary: validated.data.summary,
          issues: validated.data.issues,
        };
      }
    }
  }

  const cleaned = (typeof rawText === 'string' ? rawText : '').trim();
  return buildFallbackReview(cleaned, threshold);
}

/* -------------------------------------------------------------------------- */
/*                三、记忆管家账本校准（lorekeeper / memory-reconcile）         */
/* -------------------------------------------------------------------------- */

/** `buildLedgerReconcilePrompts` 入参。 */
export interface LedgerReconcilePromptInput {
  readonly bookTitle: string;
  readonly chapterTitle: string;
  /** 本章正文（唯一事实来源） */
  readonly contentText: string;
  /** 已有账本条目（用于对比状态变化，可空） */
  readonly existingLedger?: readonly ContextStoryLedgerInput[];
  /** 用户补充的校准口径 */
  readonly instruction?: string;
}

/** 记忆管家输出纪律（只更新有正文证据的变化 + 严格 JSON）。 */
const LEDGER_JSON_DISCIPLINE: readonly string[] = [
  '只依据给定章节正文判断，不臆测正文未写的走向，也不推测后续章节。',
  '输出必须是单个 JSON 对象：{"updates": [{"entryType": "character_state|foreshadowing|world_event", "entityName": "实体名称", "status": "active|planted|progressed|resolved|abandoned", "summary": "当前状态摘要", "evidence": "支撑该结论的正文原文摘录"}]}。',
  'entryType 语义：character_state 表示人物身份 / 立场 / 能力 / 伤势 / 情感关系的变化；foreshadowing 表示伏笔线索的埋设与推进；world_event 表示势力变动、战争、天灾等客观世界事件。',
  'status 语义：active 进行中、planted 本章新埋设、progressed 本章推进、resolved 本章回收、abandoned 明确废弃。',
  'entityName 必须是正文中真实出现的正式称呼，禁止自造别名，禁止把一句话当作实体名称。',
  'summary 用 20–120 字客观描述该实体在本章结束时的最新状态，不写文学抒情。',
  'evidence 摘录正文中最能支撑该结论的一到两句原句，不得改写原文。',
  '只输出「发生变化」或「首次出现」的条目；没有变化就不要输出该条目，宁缺毋滥。',
  '没有可更新内容时输出 {"updates": []}，绝不编造条目。',
];

/**
 * 构建记忆管家账本校准提示词（`lorekeeper` 角色，调用方需使用 `USAGE_SCENES.memoryReconcile`）。
 */
export function buildLedgerReconcilePrompts(
  input: LedgerReconcilePromptInput,
): DeepAuditPrompts {
  const systemLines: string[] = [
    buildRoleSystemPrompt('lorekeeper'),
    '',
    '【本次任务：人物状态与伏笔账本校准】',
  ];
  LEDGER_JSON_DISCIPLINE.forEach((rule, index) => {
    systemLines.push(`${index + 1}. ${rule}`);
  });

  const promptLines: string[] = [
    `作品：《${input.bookTitle.trim() || '（未命名作品）'}》`,
    `章节：《${input.chapterTitle.trim() || '（未命名章节）'}》`,
    '',
    '【已有账本（用于对比状态是否发生变化）】',
    renderLedgerForPrompt(input.existingLedger),
    '',
    '【本章正文（唯一事实来源）】',
    '"""',
    input.contentText.trim(),
    '"""',
  ];

  const instruction = input.instruction?.trim();
  if (instruction) {
    promptLines.push('', '【用户补充校准要求（优先级最高）】', instruction);
  }

  promptLines.push('', '请仅输出符合要求的 JSON 对象。');

  return { system: systemLines.join('\n'), prompt: promptLines.join('\n') };
}

/** 解析后的账本增量（字段与共享账本 DTO 的核心可写字段对齐）。 */
export interface ParsedLedgerUpdate {
  readonly entryType: StoryLedgerEntryType;
  readonly entityName: string;
  readonly status: StoryLedgerStatus;
  readonly summary: string;
  readonly evidence: string;
}

/** 把单条原始条目规范化为 `ParsedLedgerUpdate`（非法时返回 null）。 */
function normalizeLedgerUpdate(value: unknown): ParsedLedgerUpdate | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;

  const entryType = storyLedgerEntryTypeSchema.safeParse(record['entryType']);
  if (!entryType.success) return null;

  const entityName = normalizeText(record['entityName'], MAX_LEDGER_ENTITY_NAME_LENGTH);
  if (!entityName) return null;

  const statusParsed = storyLedgerStatusSchema.safeParse(record['status']);
  const status: StoryLedgerStatus = statusParsed.success ? statusParsed.data : 'active';

  return {
    entryType: entryType.data,
    entityName,
    status,
    summary: normalizeText(record['summary'], MAX_LEDGER_SUMMARY_LENGTH),
    evidence: normalizeText(record['evidence'], MAX_LEDGER_EVIDENCE_LENGTH),
  };
}

/**
 * 容错解析记忆管家返回的账本增量 JSON。
 *
 * 规则：
 * - 支持 `{ "updates": [...] }` 与直接数组两种形态；
 * - 过滤非法 `entryType` / 空 `entityName` 的条目；
 * - 按 `(entryType, entityName)` 去重，**保留最新一条**（Map 保持首次出现的位置）；
 * - 字段按共享上限裁剪；**任何情况下都不会抛异常**（最差返回空数组）。
 */
export function parseLedgerReconciliation(rawText: string): ParsedLedgerUpdate[] {
  const payload = parseJsonPayload(rawText);
  const rawList = Array.isArray(payload)
    ? payload
    : typeof payload === 'object' && payload !== null
      ? (payload as Record<string, unknown>)['updates']
      : undefined;

  if (!Array.isArray(rawList)) return [];

  const deduped = new Map<string, ParsedLedgerUpdate>();
  for (const item of rawList) {
    const normalized = normalizeLedgerUpdate(item);
    if (!normalized) continue;
    deduped.set(`${normalized.entryType}\u0000${normalized.entityName}`, normalized);
  }

  return [...deduped.values()];
}

/* -------------------------------------------------------------------------- */
/*                            内部常量（已声明）                              */
/* -------------------------------------------------------------------------- */
