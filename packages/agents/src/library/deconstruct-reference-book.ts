import { USAGE_SCENES, type AgentRole } from '@fanxiaoshuo/shared';
import type { LanguageModel } from 'ai';
import type { ModelGateway } from '../gateway/model-gateway.js';
import type { ResolvedModelConfig } from '../gateway/types.js';
import {
  buildDeconstructPrompts,
  parseDeconstructOutput,
  type DeconstructChapterInput,
  type DeconstructPromptInput,
  type ParsedDeconstructOutput,
} from '../prompts/deconstruct.js';

/**
 * AI 拆书执行引擎。
 *
 * 一次拆书 = 构造 Prompt（原创性护栏 + 预算内样章）+ **一次** `ModelGateway.generateText`
 * + 结构化解析。所有模型调用 100% 经统一网关，自动以 `book-deconstruct` 场景落盘
 * `llm_usage_logs`，上游 `ModelGatewayError` 原样透传（错误信息已由网关脱敏，
 * 绝不泄露明文 API Key）。
 */

/**
 * `deconstructReferenceBook` 的参考书元信息。
 * 与共享 `referenceBookSummarySchema` 的同名字段保持一致，但不含数据库 ID 与时间戳。
 */
export interface DeconstructReferenceBookMeta {
  readonly title: string;
  readonly author?: string;
  readonly platform: DeconstructPromptInput['platform'];
  readonly genre?: string;
  readonly tags?: readonly string[];
  readonly synopsis?: string;
  readonly metrics?: DeconstructPromptInput['metrics'];
}

/** `deconstructReferenceBook` 入参（全部为纯数据，由 Server 组装后传入）。 */
export interface DeconstructReferenceBookInput {
  readonly book: DeconstructReferenceBookMeta;
  /** 选定样章（调用方已按章节顺序排序；为空时走元信息轻量拆解） */
  readonly chapters: readonly DeconstructChapterInput[];
  /** 实际执行拆书的写书角色（决定调用的模型，默认由 Server 取 `showrunner`） */
  readonly role: AgentRole;
  /** 已解析的模型配置（由 Server 从模型配置中心解密后传入） */
  readonly config: ResolvedModelConfig;
  readonly focusNote?: string;
  readonly temperature?: number;
  /** 单次输出 Token 上限（`null` / 省略表示不限制） */
  readonly maxOutputTokens?: number | null;
  readonly abortSignal?: AbortSignal;
  /** 测试注入用 Mock 模型；生产代码不应传入 */
  readonly languageModelOverride?: LanguageModel;
}

/** `deconstructReferenceBook` 出参（可直接写入 `reference_blueprints`）。 */
export interface DeconstructReferenceBookResult extends ParsedDeconstructOutput {
  /** 实际纳入拆书样本的章节数 */
  readonly analyzedChapters: number;
  /** `provider/modelId` 快照 */
  readonly modelRef: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly estimatedCostUsd: number;
  readonly latencyMs: number;
}

/**
 * 执行一次 AI 拆书。
 *
 * 流程：构造 Prompt（注入原创性护栏与预算内样章）→ `gateway.generateText`
 * （`scene = book-deconstruct`）→ `parseDeconstructOutput` 结构化归一。
 *
 * @throws {ModelGatewayError} 上游模型错误（原样透传，已脱敏）
 */
export async function deconstructReferenceBook(
  gateway: ModelGateway,
  input: DeconstructReferenceBookInput,
): Promise<DeconstructReferenceBookResult> {
  const prompts = buildDeconstructPrompts({
    title: input.book.title,
    ...(input.book.author === undefined ? {} : { author: input.book.author }),
    platform: input.book.platform,
    ...(input.book.genre === undefined ? {} : { genre: input.book.genre }),
    ...(input.book.tags === undefined ? {} : { tags: input.book.tags }),
    ...(input.book.synopsis === undefined ? {} : { synopsis: input.book.synopsis }),
    ...(input.book.metrics === undefined ? {} : { metrics: input.book.metrics }),
    chapters: input.chapters,
    ...(input.focusNote === undefined ? {} : { focusNote: input.focusNote }),
  });

  const maxOutputTokens = input.maxOutputTokens ?? null;

  const result = await gateway.generateText({
    config: input.config,
    role: input.role,
    scene: USAGE_SCENES.bookDeconstruct,
    system: prompts.system,
    prompt: prompts.prompt,
    ...(input.temperature === undefined ? {} : { temperature: input.temperature }),
    ...(maxOutputTokens === null ? {} : { maxOutputTokens }),
    ...(input.abortSignal === undefined ? {} : { abortSignal: input.abortSignal }),
    ...(input.languageModelOverride === undefined
      ? {}
      : { languageModelOverride: input.languageModelOverride }),
  });

  const parsed = parseDeconstructOutput(result.text, {
    title: input.book.title,
    platform: input.book.platform,
    ...(input.book.genre === undefined ? {} : { genre: input.book.genre }),
  });

  const analyzedChapters = input.chapters.filter(
    (chapter) => (chapter.contentText ?? '').trim().length > 0,
  ).length;

  return {
    ...parsed,
    analyzedChapters,
    modelRef: result.modelRef,
    inputTokens: result.inputTokens,
    outputTokens: result.outputTokens,
    estimatedCostUsd: result.estimatedCostUsd,
    latencyMs: result.latencyMs,
  };
}
