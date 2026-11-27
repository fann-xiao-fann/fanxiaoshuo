import {
  CONTEXT_CARD_RECALL_REASON_LABELS,
  DEFAULT_MAX_CONTEXT_TOKENS,
  DEFAULT_PREV_CHAPTER_TAIL_CHARS,
  DEFAULT_RECENT_SUMMARIES_COUNT,
  KNOWLEDGE_CARD_CATEGORY_LABELS,
  MAX_PREV_CHAPTER_TAIL_CHARS,
  MAX_RECALLED_CARDS,
  MAX_RECENT_SUMMARIES_COUNT,
  STORY_LEDGER_ENTRY_TYPE_LABELS,
  STORY_LEDGER_STATUS_LABELS,
  isActiveStoryLedgerStatus,
  type AiContextSectionPreview,
  type AiContextSelectedCard,
  type AiWriteAction,
  type AgentRole,
  type StoryLedgerEntryType,
  type StoryLedgerStatus,
} from '@fanxiaoshuo/shared';
import {
  cosineSimilarity,
  recallKnowledgeCards,
  type ContextKnowledgeCardInput,
  type RecalledKnowledgeCard,
} from './card-recall.js';
import { estimateTokens } from './token-estimator.js';
import {
  formatReferenceBlueprintSection,
  type ContextReferenceBlueprintInput,
} from './reference-blueprint.js';
import { buildActionTaskInstruction, buildChapterWriterSystemPrompt } from '../prompts/chapter-writer.js';

/**
 * 参考拆书蓝图上下文（纯函数渲染器与类型定义见 `./reference-blueprint.js`）。
 * 从本模块再导出，保证 `@fanxiaoshuo/agents` 单一入口即可获取注入契约。
 */
export { formatReferenceBlueprintSection };
export type { ContextReferenceBlueprintInput };

/**
 * 预算感知的章节上下文组装器。
 *
 * 输入是「一本书的静态记忆（总大纲 / 设定卡）+ 动态记忆（前情摘要 / 上一章尾部）+ 当前章草稿」，
 * 输出是可直接喂给 `ModelGateway` 的 `systemPrompt` / `userPrompt`，以及供前端上下文预览面板渲染的
 * 分段 Token 账本（字段与共享 `aiContextPreviewResponseSchema` 对齐）。
 *
 * 全流程纯函数、确定性：同样的输入永远得到同样的分段顺序、同样的裁剪结果与同样的 `truncated` 标记。
 */

/* -------------------------------------------------------------------------- */
/*                                  输入类型                                   */
/* -------------------------------------------------------------------------- */

/** 书本基本信息（总大纲之外的轻量元数据）。 */
export interface ContextBookInfo {
  readonly title: string;
  readonly genre?: string;
  readonly synopsis?: string;
  readonly targetChapterWords?: number;
}

/** 全书总大纲（四个字段与 `bookOutlineDtoSchema` 对齐）。 */
export interface ContextBookOutlineInput {
  readonly mainPlot: string;
  readonly worldSetting: string;
  readonly styleGuide: string;
  readonly endingPlan: string;
}

/** 前序章节摘要（`recentSummaries` 数组按时间顺序从旧到新）。 */
export interface ContextRecentSummaryInput {
  readonly chapterTitle: string;
  readonly summary: string;
  readonly keyEvents?: readonly string[];
  /**
   * 摘要向量（Change 8，可省）。存在且与 `options.queryEmbedding` 同维度时参与
   * 「混合语义召回」：除最近 N 条外，额外从更早历史中捞回语义最相关的前情。
   * 省略 / `null` 时行为与 Change 3 完全一致（100% 向后兼容）。
   */
  readonly embedding?: readonly number[] | null;
}

/**
 * 人物状态与伏笔账本条目（Change 8）。
 * 与共享 `storyLedgerEntryDtoSchema` 同口径，但只取上下文渲染必需字段，不耦合数据库 ID 约束。
 */
export interface ContextStoryLedgerInput {
  readonly id: string;
  readonly entryType: StoryLedgerEntryType;
  readonly entityName: string;
  readonly status: StoryLedgerStatus;
  readonly summary: string;
  readonly evidence?: string;
  readonly lastChapterTitle?: string;
}

/** 上一章正文（只取尾部做承接）。 */
export interface ContextPrevChapterInput {
  readonly title: string;
  readonly contentText: string;
}

/** 当前章标题、草稿正文与细纲。 */
export interface ContextCurrentChapterInput {
  readonly title: string;
  readonly contentText: string;
  readonly outline?: string;
}

/** 组装选项（与共享 `aiContextOptionsShape` 同义，额外支持预算精细化参数）。 */
export interface AssembleChapterContextOptions {
  readonly action: AiWriteAction;
  readonly role?: AgentRole;
  readonly instruction?: string;
  readonly selectedText?: string;
  readonly cardIds?: readonly string[];
  readonly includeOutline?: boolean;
  readonly includePrevChapterTail?: boolean;
  readonly maxRecentSummaries?: number;
  readonly maxContextTokens?: number;
  readonly prevChapterTailChars?: number;
  readonly targetWords?: number;
  readonly queryEmbedding?: readonly number[] | null;
}

/** `assembleChapterContext` 完整入参。 */
export interface AssembleChapterContextInput {
  readonly book: ContextBookInfo;
  readonly outline?: ContextBookOutlineInput | null;
  /**
   * 作品已绑定的参考拆书蓝图（可选，省略 / `null` 时行为与既有实现 100% 一致）。
   * 注入后会在 `book-outline` 之后、`knowledge-cards` 之前生成预算感知分段。
   */
  readonly referenceBlueprint?: ContextReferenceBlueprintInput | null;
  readonly cards?: readonly ContextKnowledgeCardInput[];
  /** 前序章节摘要，按时间顺序从旧到新 */
  readonly recentSummaries?: readonly ContextRecentSummaryInput[];
  /**
   * 人物状态与伏笔账本（Change 8，可省）。
   * 只注入活跃条目，在 `knowledge-cards` 之后、`recent-summaries` 之前生成分段；
   * 省略 / `null` 时行为与 Change 3 完全一致（100% 向后兼容）。
   */
  readonly storyLedger?: readonly ContextStoryLedgerInput[];
  readonly prevChapter?: ContextPrevChapterInput | null;
  readonly chapter: ContextCurrentChapterInput;
  readonly options: AssembleChapterContextOptions;
}

/* -------------------------------------------------------------------------- */
/*                                  输出类型                                   */
/* -------------------------------------------------------------------------- */

/**
 * 组装结果。
 *
 * 前 9 个字段与共享 `aiContextPreviewResponseSchema` 一致（`systemPromptPreview` / `userPromptPreview`
 * 直接等于完整提示词），另外附带完整提示词字段 `systemPrompt` / `userPrompt` 供服务端调用模型。
 */
export interface AssembledChapterContext {
  /** 系统提示词（角色边界 + 本书信息 + 动作规则） */
  readonly systemPrompt: string;
  /** 用户提示词（各分段按顺序拼接） */
  readonly userPrompt: string;
  /** 系统 + 用户提示词的估算 Token 总量 */
  readonly estimatedTokens: number;
  readonly maxContextTokens: number;
  /** 任一分段被裁剪时为 true */
  readonly truncated: boolean;
  readonly sections: readonly AiContextSectionPreview[];
  readonly selectedCards: readonly AiContextSelectedCard[];
  /** 实际纳入的前序章节摘要条数（裁剪后会减少） */
  readonly recentSummariesCount: number;
  /** 上一章标题，无上一章时为 null */
  readonly prevChapterTitle: string | null;
  /** 与 `systemPrompt` 相同，对齐共享 `aiContextPreviewResponseSchema` 字段 */
  readonly systemPromptPreview: string;
  /** 与 `userPrompt` 相同，对齐共享 `aiContextPreviewResponseSchema` 字段 */
  readonly userPromptPreview: string;
}

/* -------------------------------------------------------------------------- */
/*                                  内部常量                                   */
/* -------------------------------------------------------------------------- */

/** 分段稳定标识。 */
const SECTION_KEYS = {
  outline: 'book-outline',
  blueprint: 'reference-blueprint',
  cards: 'knowledge-cards',
  ledger: 'story-ledger',
  summaries: 'recent-summaries',
  prevTail: 'prev-chapter-tail',
  current: 'current-chapter',
  instruction: 'instruction',
} as const;

/** 分段中文名（前端预览面板直接展示）。 */
const SECTION_LABELS = {
  outline: '全书总大纲与世界观',
  blueprint: '参考拆书蓝图',
  cards: '设定卡记忆',
  ledger: '人物状态与伏笔账本',
  summaries: '前序章节摘要',
  prevTail: '上一章尾部衔接',
  current: '当前章节细纲与正文',
  instruction: '本轮写作任务与指令',
} as const;

/** 账本分组顺序：人物状态 → 伏笔线索 → 世界事件。 */
const STORY_LEDGER_GROUP_ORDER: readonly StoryLedgerEntryType[] = [
  'character_state',
  'foreshadowing',
  'world_event',
];

/** 语义召回前情摘要的相似度阈值（低于该值视为与本章无关）。 */
const SEMANTIC_SUMMARY_SIMILARITY_THRESHOLD = 0.25;

/** 语义召回前情摘要的条数上限。 */
const MAX_SEMANTIC_RECALLED_SUMMARIES = 2;

/** 计算召回查询文本时截取的当前正文尾部字数。 */
const QUERY_CONTENT_TAIL_CHARS = 400;

/** 裁剪循环的防御性上限（正常路径远小于该值）。 */
const MAX_SHRINK_ITERATIONS = 256;

/* -------------------------------------------------------------------------- */
/*                                  内部状态                                   */
/* -------------------------------------------------------------------------- */

/** 未被裁剪的前序摘要条目（附带是否为「语义召回前情」）。 */
interface RetainedSummary {
  readonly entry: ContextRecentSummaryInput;
  /** `true` = 来自更早历史、由向量余弦相似度捞回 */
  readonly semanticRecall: boolean;
}

/** 裁剪过程的可变状态（仅在单次 `assembleChapterContext` 调用内使用）。 */
interface AssemblyState {
  /** 设定卡正文渲染级别：`full` 含详细设定，`summary` 仅保留摘要 */
  cardDetail: 'full' | 'summary';
  /** 当前纳入的设定卡（顺序 = selected → pinned → recalled） */
  cards: RecalledKnowledgeCard[];
  /** 当前纳入的前序摘要（旧 → 新，已含语义召回条目） */
  summaries: RetainedSummary[];
  /** 当前纳入的账本条目（保持入参顺序） */
  ledger: ContextStoryLedgerInput[];
  /** 上一章尾部保留字数 */
  prevTailChars: number;
  /** 当前章正文保留字数（从尾部保留） */
  currentBodyChars: number;
  /** 总大纲正文字符上限 */
  outlineChars: number;
  /** 参考拆书蓝图正文字符上限（无蓝图时为 0） */
  blueprintChars: number;
  truncation: {
    cards: boolean;
    summaries: boolean;
    ledger: boolean;
    prevTail: boolean;
    current: boolean;
    outline: boolean;
    blueprint: boolean;
  };
}

/** 待落盘的分段草稿。 */
interface SectionDraft {
  readonly key: string;
  readonly label: string;
  readonly text: string;
  readonly truncated: boolean;
}

/* -------------------------------------------------------------------------- */
/*                                  渲染工具                                   */
/* -------------------------------------------------------------------------- */

/** 取文本尾部指定字数（按码点计，避免截断代理对）。 */
function tailOf(text: string, maxChars: number): string {
  const chars = Array.from(text);
  if (chars.length <= maxChars) return text;
  return chars.slice(chars.length - maxChars).join('');
}

/** 取文本头部指定字数。 */
function headOf(text: string, maxChars: number): string {
  const chars = Array.from(text);
  if (chars.length <= maxChars) return text;
  return `${chars.slice(0, maxChars).join('')}…`;
}

/** 文本的码点长度。 */
function charLength(text: string): number {
  return Array.from(text).length;
}

/** 非负整数裁剪。 */
function clampInt(value: number, min: number, max: number): number {
  const safe = Number.isFinite(value) ? Math.floor(value) : min;
  return Math.min(max, Math.max(min, safe));
}

/** 渲染单张设定卡（`detail = 'summary'` 时省略详细设定）。 */
function renderCardBlock(entry: RecalledKnowledgeCard, detail: 'full' | 'summary'): string {
  const { card, reason } = entry;
  const categoryLabel = KNOWLEDGE_CARD_CATEGORY_LABELS[card.category];
  const reasonLabel = CONTEXT_CARD_RECALL_REASON_LABELS[reason];
  const lines: string[] = [`### 【${categoryLabel}】${card.title.trim()}（${reasonLabel}）`];

  const aliases = card.aliases.map((alias) => alias.trim()).filter((alias) => alias.length > 0);
  if (aliases.length > 0) lines.push(`- 别名：${aliases.join('、')}`);

  const tags = card.tags.map((tag) => tag.trim()).filter((tag) => tag.length > 0);
  if (tags.length > 0) lines.push(`- 标签：${tags.join('、')}`);

  const summary = card.summary.trim();
  if (summary) lines.push(`- 摘要：${summary}`);

  const content = card.content.trim();
  if (detail === 'full' && content && content !== summary) {
    lines.push(`- 详细设定：${content}`);
  }

  return lines.join('\n');
}

/** 渲染设定卡分段（无卡片时返回 null）。 */
function renderCardsSection(
  cards: readonly RecalledKnowledgeCard[],
  detail: 'full' | 'summary',
): string | null {
  if (cards.length === 0) return null;
  const blocks = cards.map((entry) => renderCardBlock(entry, detail));
  return `## ${SECTION_LABELS.cards}\n\n${blocks.join('\n\n')}`;
}

/** 渲染前情摘要分段（无摘要时返回 null）。 */
function renderSummariesSection(summaries: readonly RetainedSummary[]): string | null {
  if (summaries.length === 0) return null;

  const hasSemanticRecall = summaries.some((entry) => entry.semanticRecall);
  const lines: string[] = [
    `## ${SECTION_LABELS.summaries}`,
    hasSemanticRecall
      ? '以下是当前章之前已发生剧情的客观摘要，按时间顺序从早到晚（标注「语义召回前情」的条目来自更早章节，与本章语义高度相关）：'
      : '以下是当前章之前已发生剧情的客观摘要，按时间顺序从早到晚：',
  ];

  summaries.forEach((retained, index) => {
    const entry = retained.entry;
    const marker = retained.semanticRecall ? '（语义召回前情）' : '';
    lines.push(`${index + 1}. 《${entry.chapterTitle.trim() || '未命名章节'}》${marker}`);
    const summary = entry.summary.trim();
    if (summary) lines.push(`   摘要：${summary}`);
    const keyEvents = (entry.keyEvents ?? []).map((event) => event.trim()).filter((event) => event.length > 0);
    if (keyEvents.length > 0) lines.push(`   关键事件：${keyEvents.join('；')}`);
  });

  return lines.join('\n');
}

/** 渲染单条账本条目（含状态、摘要、证据与最近出场章节）。 */
function renderLedgerEntry(entry: ContextStoryLedgerInput): string {
  const name = entry.entityName.trim() || '（未命名条目）';
  const statusLabel = STORY_LEDGER_STATUS_LABELS[entry.status];
  const lines: string[] = [`- ${name}（${statusLabel}）`];

  const summary = entry.summary.trim();
  if (summary) lines.push(`  当前状态：${summary}`);

  const evidence = entry.evidence?.trim();
  if (evidence) lines.push(`  正文证据：${evidence}`);

  const lastChapterTitle = entry.lastChapterTitle?.trim();
  if (lastChapterTitle) lines.push(`  最近出场：《${lastChapterTitle}》`);

  return lines.join('\n');
}

/**
 * 渲染人物状态与伏笔账本分段（无活跃条目返回 null）。
 *
 * 分组顺序固定为 `character_state` → `foreshadowing` → `world_event`，
 * 空分组不输出小标题，保证分段内容与 Token 账本可解释。
 */
function renderStoryLedgerSection(entries: readonly ContextStoryLedgerInput[]): string | null {
  if (entries.length === 0) return null;

  const blocks: string[] = [`## ${SECTION_LABELS.ledger}`];
  blocks.push('以下是本书仍处于活跃状态的人物状态与伏笔线索，写作时必须与之保持一致：');

  let renderedGroups = 0;
  for (const entryType of STORY_LEDGER_GROUP_ORDER) {
    const groupEntries = entries.filter((entry) => entry.entryType === entryType);
    if (groupEntries.length === 0) continue;
    renderedGroups += 1;
    blocks.push('', `### ${STORY_LEDGER_ENTRY_TYPE_LABELS[entryType]}`, groupEntries.map(renderLedgerEntry).join('\n'));
  }

  if (renderedGroups === 0) return null;
  return blocks.join('\n');
}

/** 渲染上一章尾部衔接分段（无尾部或已裁空时返回 null）。 */
function renderPrevTailSection(
  prevChapter: ContextPrevChapterInput | null | undefined,
  tailChars: number,
): string | null {
  const body = prevChapter?.contentText ?? '';
  if (!prevChapter || tailChars <= 0 || !body.trim()) return null;

  const tail = tailOf(body, tailChars).trim();
  if (!tail) return null;

  return [
    `## ${SECTION_LABELS.prevTail}`,
    `上一章《${prevChapter.title.trim() || '未命名章节'}》的结尾片段（仅供承接场景与语气，不要照抄）：`,
    '',
    tail,
  ].join('\n');
}

/** 渲染当前章分段（始终保留标题、细纲与选区）。 */
function renderCurrentSection(
  chapter: ContextCurrentChapterInput,
  selectedText: string,
  bodyChars: number,
): string {
  const lines: string[] = [
    `## ${SECTION_LABELS.current}`,
    `章节标题：${chapter.title.trim() || '（未命名章节）'}`,
  ];

  const outline = chapter.outline?.trim();
  if (outline) lines.push('', '本章细纲：', outline);

  const body = chapter.contentText;
  if (body.trim() && bodyChars > 0) {
    const kept = tailOf(body, bodyChars);
    const wasCut = charLength(kept) < charLength(body);
    lines.push('', '当前正文（已写内容，续写需自然承接最后一段）：', wasCut ? `…${kept.trimStart()}` : kept);
  }

  if (selectedText) lines.push('', '编辑器当前选中片段（写作动作的作用对象）：', selectedText);

  return lines.join('\n');
}

/** 把总大纲四个字段渲染为分段正文（全部为空返回 null）。 */
function buildOutlineBody(outline: ContextBookOutlineInput | null | undefined): string | null {
  if (!outline) return null;

  const fields: readonly (readonly [string, string])[] = [
    ['主线剧情', outline.mainPlot],
    ['世界观设定', outline.worldSetting],
    ['文风与禁忌', outline.styleGuide],
    ['结局规划', outline.endingPlan],
  ];

  const bodyLines = fields
    .map(([label, value]) => [label, value.trim()] as const)
    .filter(([, value]) => value.length > 0)
    .map(([label, value]) => `- ${label}：${value}`);

  if (bodyLines.length === 0) return null;

  return bodyLines.join('\n');
}

/**
 * 渲染参考拆书蓝图分段（未绑定蓝图返回 null）。
 *
 * 蓝图正文参与与总大纲相同的「字符预算 + 头部截断」机制：预算为 0 时保留一行
 * 原创性护栏占位（避免模型误以为可以照搬参考作品），保证分段账本可解释。
 */
function renderBlueprintSection(
  referenceBlueprint: ContextReferenceBlueprintInput | null | undefined,
  blueprintChars: number,
): { text: string; truncated: boolean } | null {
  if (!referenceBlueprint) return null;

  const heading = `## ${SECTION_LABELS.blueprint}`;
  const body = formatReferenceBlueprintSection(referenceBlueprint);
  if (!body.trim()) return null;

  const fullLength = charLength(body);
  if (blueprintChars <= 0) {
    return {
      text: `${heading}\n（参考拆书蓝图因上下文预算限制已省略；仍须保持原创，严禁照搬任何参考作品的人名、专有名词与桥段。）`,
      truncated: true,
    };
  }

  const kept = headOf(body, blueprintChars);
  return {
    text: `${heading}\n${kept}`,
    truncated: blueprintChars < fullLength,
  };
}

/** 渲染总大纲分段（正文为空返回 null）。 */
function renderOutlineSection(
  outline: ContextBookOutlineInput | null | undefined,
  outlineChars: number,
): { text: string; truncated: boolean } | null {
  const body = buildOutlineBody(outline);
  if (body === null) return null;

  const fullLength = charLength(body);
  if (outlineChars <= 0) {
    return {
      text: `## ${SECTION_LABELS.outline}\n（总大纲内容因上下文预算限制已省略，请严格遵循既有设定卡与文风禁忌。）`,
      truncated: true,
    };
  }

  const truncatedBody = headOf(body, outlineChars);
  return {
    text: `## ${SECTION_LABELS.outline}\n${truncatedBody}`,
    truncated: outlineChars < fullLength,
  };
}

/* -------------------------------------------------------------------------- */
/*                                  组装主流程                                 */
/* -------------------------------------------------------------------------- */

/** 依据当前状态渲染全部分段与提示词。 */
function renderSnapshot(
  input: AssembleChapterContextInput,
  state: AssemblyState,
  systemPrompt: string,
): {
  sections: AiContextSectionPreview[];
  selectedCards: AiContextSelectedCard[];
  userPrompt: string;
  estimatedTokens: number;
  truncated: boolean;
} {
  const drafts: SectionDraft[] = [];

  if (input.options.includeOutline !== false) {
    const outlineSection = renderOutlineSection(input.outline, state.outlineChars);
    if (outlineSection) {
      drafts.push({
        key: SECTION_KEYS.outline,
        label: SECTION_LABELS.outline,
        text: outlineSection.text,
        truncated: outlineSection.truncated || state.truncation.outline,
      });
    }
  }

  const blueprintSection = renderBlueprintSection(input.referenceBlueprint, state.blueprintChars);
  if (blueprintSection) {
    drafts.push({
      key: SECTION_KEYS.blueprint,
      label: SECTION_LABELS.blueprint,
      text: blueprintSection.text,
      truncated: blueprintSection.truncated || state.truncation.blueprint,
    });
  }

  const cardsSection = renderCardsSection(state.cards, state.cardDetail);
  if (cardsSection) {
    drafts.push({
      key: SECTION_KEYS.cards,
      label: SECTION_LABELS.cards,
      text: cardsSection,
      truncated: state.truncation.cards,
    });
  }

  const ledgerSection = renderStoryLedgerSection(state.ledger);
  if (ledgerSection) {
    drafts.push({
      key: SECTION_KEYS.ledger,
      label: SECTION_LABELS.ledger,
      text: ledgerSection,
      truncated: state.truncation.ledger,
    });
  } else if (state.truncation.ledger) {
    drafts.push({
      key: SECTION_KEYS.ledger,
      label: SECTION_LABELS.ledger,
      text: `## ${SECTION_LABELS.ledger}\n（账本条目因上下文预算限制已省略。）`,
      truncated: true,
    });
  }

  const summariesSection = renderSummariesSection(state.summaries);
  if (summariesSection) {
    drafts.push({
      key: SECTION_KEYS.summaries,
      label: SECTION_LABELS.summaries,
      text: summariesSection,
      truncated: state.truncation.summaries,
    });
  }

  if (input.options.includePrevChapterTail !== false) {
    const prevTailSection = renderPrevTailSection(input.prevChapter, state.prevTailChars);
    if (prevTailSection) {
      drafts.push({
        key: SECTION_KEYS.prevTail,
        label: SECTION_LABELS.prevTail,
        text: prevTailSection,
        truncated: state.truncation.prevTail,
      });
    } else if (state.truncation.prevTail) {
      drafts.push({
        key: SECTION_KEYS.prevTail,
        label: SECTION_LABELS.prevTail,
        text: `## ${SECTION_LABELS.prevTail}\n（上一章尾部因上下文预算限制已省略。）`,
        truncated: true,
      });
    }
  }

  const selectedText = input.options.selectedText?.trim() ?? '';
  const currentSection = renderCurrentSection(input.chapter, selectedText, state.currentBodyChars);
  drafts.push({
    key: SECTION_KEYS.current,
    label: SECTION_LABELS.current,
    text: currentSection,
    truncated: state.truncation.current,
  });

  const instructionSection = [
    `## ${SECTION_LABELS.instruction}`,
    buildActionTaskInstruction({
      action: input.options.action,
      instruction: input.options.instruction,
      selectedText,
      targetWords: resolveTargetWords(input),
    }),
  ].join('\n');
  drafts.push({
    key: SECTION_KEYS.instruction,
    label: SECTION_LABELS.instruction,
    text: instructionSection,
    truncated: false,
  });

  const sections: AiContextSectionPreview[] = drafts.map((draft) => ({
    key: draft.key,
    label: draft.label,
    estimatedTokens: estimateTokens(draft.text),
    truncated: draft.truncated,
    preview: draft.text,
  }));

  const selectedCards: AiContextSelectedCard[] = state.cards.map((entry) => ({
    id: entry.card.id,
    title: entry.card.title.trim(),
    category: entry.card.category,
    reason: entry.reason,
    score: entry.score,
    estimatedTokens: estimateTokens(renderCardBlock(entry, state.cardDetail)),
  }));

  const userPrompt = drafts.map((draft) => draft.text).join('\n\n');
  const estimatedTokens = estimateTokens(systemPrompt) + estimateTokens(userPrompt);

  return {
    sections,
    selectedCards,
    userPrompt,
    estimatedTokens,
    truncated: sections.some((section) => section.truncated),
  };
}

/** 解析目标字数：请求显式值优先，其次书本默认章节字数。 */
function resolveTargetWords(input: AssembleChapterContextInput): number | undefined {
  const explicit = input.options.targetWords;
  if (explicit !== undefined && Number.isFinite(explicit) && explicit > 0) return Math.floor(explicit);
  const fallback = input.book.targetChapterWords;
  if (fallback !== undefined && Number.isFinite(fallback) && fallback > 0) return Math.floor(fallback);
  return undefined;
}

/** 找出最后一个满足条件的下标（ES2023 `findLastIndex` 的显式实现，便于阅读）。 */
function lastIndexWhere<T>(items: readonly T[], predicate: (item: T) => boolean): number {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index];
    if (item !== undefined && predicate(item)) return index;
  }
  return -1;
}

/**
 * 选取要纳入上下文的前序摘要（最近 N 条 + 可选语义召回）。
 *
 * 无 `queryEmbedding`、或历史摘要不超过 `maxRecentSummaries`、或摘要尚无向量时，
 * 结果与 Change 3 的「只取最近 N 条」完全一致（100% 向后兼容）。
 *
 * 语义召回规则：从更早的历史摘要中挑选 `cosineSimilarity > 0.25` 的条目，
 * 按相似度取前 2 条，最后按原时间顺序与最近摘要合并（不重复、不乱序）。
 */
function buildRetainedSummaries(
  allSummaries: readonly ContextRecentSummaryInput[],
  maxRecentSummaries: number,
  queryEmbedding: readonly number[] | null | undefined,
): RetainedSummary[] {
  if (maxRecentSummaries <= 0) return [];

  const recentStart = Math.max(0, allSummaries.length - maxRecentSummaries);
  const recent: RetainedSummary[] = allSummaries
    .slice(recentStart)
    .map((entry) => ({ entry, semanticRecall: false }));

  if (!queryEmbedding || queryEmbedding.length === 0 || recentStart === 0) return recent;

  const recalled = allSummaries
    .slice(0, recentStart)
    .map((entry, index) => ({
      entry,
      index,
      similarity:
        entry.embedding && entry.embedding.length > 0
          ? cosineSimilarity(queryEmbedding, entry.embedding)
          : null,
    }))
    .filter(
      (item): item is { entry: ContextRecentSummaryInput; index: number; similarity: number } =>
        item.similarity !== null && item.similarity > SEMANTIC_SUMMARY_SIMILARITY_THRESHOLD,
    )
    .sort((left, right) =>
      right.similarity === left.similarity
        ? left.index - right.index
        : right.similarity - left.similarity,
    )
    .slice(0, MAX_SEMANTIC_RECALLED_SUMMARIES)
    .sort((left, right) => left.index - right.index)
    .map((item): RetainedSummary => ({ entry: item.entry, semanticRecall: true }));

  return [...recalled, ...recent];
}

/**
 * 执行一步确定性裁剪。
 *
 * 顺序固定（与设计文档一致）：
 * 1. 设定卡正文降级为仅摘要；
 * 2. 从末尾移除自动召回卡；
 * 3. 移除多余常驻置顶卡（保留 `sortOrder` 最小的核心卡）；
 * 4. 从最旧开始减少前情摘要条数；
 * 5. 逐条减少账本条目（在裁剪前情摘要之后、裁剪上一章尾部之前）；
 * 6. 从头部截断上一章尾部（保留最贴近本章的结尾）；
 * 7. 从头部截断当前章正文（保留最新尾部）；
 * 8. 截断总大纲尾部；
 * 9. 截断参考拆书蓝图正文（风格规律晚于总大纲被裁剪）；
 * 10. 最后才移除核心置顶卡。
 *
 * @returns 状态是否发生变化（`false` 表示已无可裁剪项）
 */
function shrinkOnce(state: AssemblyState): boolean {
  if (
    state.cardDetail === 'full' &&
    state.cards.some((entry) => {
      const content = entry.card.content.trim();
      return content.length > 0 && content !== entry.card.summary.trim();
    })
  ) {
    state.cardDetail = 'summary';
    state.truncation.cards = true;
    return true;
  }

  const recalledIndex = lastIndexWhere(state.cards, (entry) => entry.reason === 'recalled');
  if (recalledIndex >= 0) {
    state.cards.splice(recalledIndex, 1);
    state.truncation.cards = true;
    return true;
  }

  const pinnedIndices: number[] = [];
  state.cards.forEach((entry, index) => {
    if (entry.reason === 'pinned') pinnedIndices.push(index);
  });
  if (pinnedIndices.length > 1) {
    const lastPinnedIndex = pinnedIndices[pinnedIndices.length - 1];
    if (lastPinnedIndex !== undefined) {
      state.cards.splice(lastPinnedIndex, 1);
      state.truncation.cards = true;
      return true;
    }
  }

  if (state.summaries.length > 0) {
    state.summaries.shift();
    state.truncation.summaries = true;
    return true;
  }

  if (state.ledger.length > 0) {
    state.ledger.pop();
    state.truncation.ledger = true;
    return true;
  }

  if (state.prevTailChars > 0) {
    state.prevTailChars = Math.floor(state.prevTailChars / 2);
    state.truncation.prevTail = true;
    return true;
  }

  if (state.currentBodyChars > 0) {
    state.currentBodyChars = Math.floor(state.currentBodyChars / 2);
    state.truncation.current = true;
    return true;
  }

  if (state.outlineChars > 0) {
    state.outlineChars = Math.floor(state.outlineChars / 2);
    state.truncation.outline = true;
    return true;
  }

  if (state.blueprintChars > 0) {
    state.blueprintChars = Math.floor(state.blueprintChars / 2);
    state.truncation.blueprint = true;
    return true;
  }

  const corePinnedIndex = lastIndexWhere(state.cards, (entry) => entry.reason === 'pinned');
  if (corePinnedIndex >= 0) {
    state.cards.splice(corePinnedIndex, 1);
    state.truncation.cards = true;
    return true;
  }

  return false;
}

/**
 * 组装章节写作上下文。
 *
 * 召回顺序、分段顺序与裁剪顺序全部确定；预算内不做任何裁剪（`truncated: false`）。
 */
export function assembleChapterContext(
  input: AssembleChapterContextInput,
): AssembledChapterContext {
  const maxContextTokens = Math.max(
    1,
    clampInt(input.options.maxContextTokens ?? DEFAULT_MAX_CONTEXT_TOKENS, 1, Number.MAX_SAFE_INTEGER),
  );
  const maxRecentSummaries = clampInt(
    input.options.maxRecentSummaries ?? DEFAULT_RECENT_SUMMARIES_COUNT,
    0,
    MAX_RECENT_SUMMARIES_COUNT,
  );
  const prevChapterTailChars = clampInt(
    input.options.prevChapterTailChars ?? DEFAULT_PREV_CHAPTER_TAIL_CHARS,
    0,
    MAX_PREV_CHAPTER_TAIL_CHARS,
  );
  const targetWords = resolveTargetWords(input);

  const chapterContent = input.chapter.contentText;
  const selectedText = input.options.selectedText?.trim() ?? '';
  const queryText = [
    input.chapter.title,
    input.chapter.outline ?? '',
    selectedText,
    tailOf(chapterContent, QUERY_CONTENT_TAIL_CHARS),
    input.options.instruction ?? '',
  ]
    .filter((part) => part.trim().length > 0)
    .join('\n');

  const recalledCards = recallKnowledgeCards({
    cards: input.cards ?? [],
    selectedCardIds: input.options.cardIds,
    queryText,
    queryEmbedding: input.options.queryEmbedding ?? null,
    maxRecalledCards: MAX_RECALLED_CARDS,
  });

  const allSummaries = input.recentSummaries ?? [];
  const prevChapterBody = input.prevChapter?.contentText ?? '';
  const outlineFullBody = charLength(buildOutlineBody(input.outline) ?? '');
  const blueprintFullBody = input.referenceBlueprint
    ? charLength(formatReferenceBlueprintSection(input.referenceBlueprint))
    : 0;

  const state: AssemblyState = {
    cardDetail: 'full',
    cards: [...recalledCards],
    summaries: buildRetainedSummaries(
      allSummaries,
      maxRecentSummaries,
      input.options.queryEmbedding ?? null,
    ),
    ledger: (input.storyLedger ?? []).filter((entry) => isActiveStoryLedgerStatus(entry.status)),
    prevTailChars:
      input.options.includePrevChapterTail === false
        ? 0
        : Math.min(prevChapterTailChars, charLength(prevChapterBody)),
    currentBodyChars: charLength(chapterContent),
    outlineChars: outlineFullBody,
    blueprintChars: blueprintFullBody,
    truncation: {
      cards: false,
      summaries: false,
      ledger: false,
      prevTail: false,
      current: false,
      outline: false,
      blueprint: false,
    },
  };

  const systemPrompt = buildChapterWriterSystemPrompt({
    role: input.options.role ?? 'writer',
    action: input.options.action,
    bookTitle: input.book.title,
    genre: input.book.genre,
    styleGuide: input.outline?.styleGuide,
    targetWords,
  });

  let snapshot = renderSnapshot(input, state, systemPrompt);
  let iterations = 0;
  while (snapshot.estimatedTokens > maxContextTokens && iterations < MAX_SHRINK_ITERATIONS) {
    iterations += 1;
    if (!shrinkOnce(state)) break;
    snapshot = renderSnapshot(input, state, systemPrompt);
  }

  return {
    systemPrompt,
    userPrompt: snapshot.userPrompt,
    estimatedTokens: snapshot.estimatedTokens,
    maxContextTokens,
    truncated: snapshot.truncated,
    sections: snapshot.sections,
    selectedCards: snapshot.selectedCards,
    recentSummariesCount: state.summaries.length,
    prevChapterTitle: input.prevChapter?.title ?? null,
    systemPromptPreview: systemPrompt,
    userPromptPreview: snapshot.userPrompt,
  };
}
