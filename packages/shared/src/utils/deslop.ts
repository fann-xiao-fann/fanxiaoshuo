/**
 * 确定性中文「AI 味」套话扫描器（前后端与 Worker 唯一真相来源）。
 *
 * 设计原则：
 * 1. **纯函数 · 零随机**：同一文本在任何环境（Node / 浏览器 / Worker）扫描结果完全一致，
 *    便于前端预览与 Worker 落盘报告做严格比对；
 * 2. **可叠加词表**：内置词表之外支持叠加参考蓝图携带的 `forbiddenCliches`，
 *    并自动过滤空串与过短（< 2 字符）的误伤项，避免「的」「了」这类单字把分数打穿；
 * 3. **双维度度量**：既输出绝对命中数，也输出千字密度，
 *    避免长章节因字数多而被判定「更脏」，也避免三五百字片段被误判「很干净」。
 *
 * 注意：这里只做「机械套话」的统计，不做语义判断。
 * 最终改写由 `packages/agents` 的定向去 AI 味 Prompt 完成，扫描器只负责定位与前后对比。
 */

import { countNovelWords } from './word-count.js';

/* -------------------------------------------------------------------------- */
/*                                 内置词表                                    */
/* -------------------------------------------------------------------------- */

/**
 * 内置高频中文网文 AI 腔表达（Clean-room 原创整理，非任何外部词库拷贝）。
 *
 * 收录标准：在大量 AI 生成网文中反复出现、且真人作者通常会替换为具体动作或细节的
 * 程式化连接语、情绪套语与比喻模板。词条均 ≥ 2 字，避免单字误伤。
 */
export const DEFAULT_AI_CLICHE_PATTERNS: readonly string[] = [
  // 情绪 / 心理程式化
  '不由得',
  '心中一凛',
  '心中暗道',
  '心头一震',
  '浑身一震',
  '深吸一口气',
  '倒吸一口凉气',
  '瞳孔骤缩',
  '瞳孔剧烈收缩',
  '眉头微皱',
  '眼神微冷',
  '嘴角微扬',
  '微微一笑',
  '暗暗下定决心',
  '不禁感叹',
  '不由分说',
  '毫不犹豫',
  '丝毫没有',
  // 神态 / 动作模板
  '眼中闪过一丝',
  '嘴角勾起一抹',
  '缓缓开口',
  '沉声说道',
  '意味深长地看了',
  '脸色瞬间惨白',
  '浑身汗毛倒竖',
  // 环境 / 比喻模板
  '空气仿佛凝固',
  '空气中弥漫着诡异',
  '时间仿佛静止',
  '仿佛时间被拉长',
  '仿佛在诉说着',
  '如同置身冰窖',
  '如同一道闪电',
  '宛如',
  '犹如',
  '一股难以言喻',
  '一股莫名的',
  // 时间副词堆砌
  '刹那间',
  '电光火石之间',
  '一时间',
  '与此同时',
  // 议论文式连接语（小说正文里极少自然出现）
  '不仅如此',
  '值得注意的是',
  '总而言之',
  '换句话说',
  '令人惊叹',
];

/* -------------------------------------------------------------------------- */
/*                                 扫描结果                                    */
/* -------------------------------------------------------------------------- */

/** 单次扫描结果（可直接投影为 `workflowDeslopReportSchema` 的前后对比字段）。 */
export interface AiClicheScanResult {
  /** 按统一口径统计的字数（空白与不可见字符不计） */
  readonly wordCount: number;
  /** 命中词 → 命中次数（仅包含命中次数 > 0 的词条） */
  readonly matchesByTerm: Readonly<Record<string, number>>;
  /** 全部词条的命中次数总和 */
  readonly totalMatches: number;
  /** 命中的去重词条（按命中次数降序，次数相同按词条升序保证确定性） */
  readonly uniqueCliches: readonly string[];
  /** 千字套话密度（每 1000 字命中次数，保留 2 位小数；空文本为 0） */
  readonly clicheDensityPer1k: number;
  /** 0–100 整数洁净度评分（100 为完全干净，越低 AI 味越重） */
  readonly aiFlavorScore: number;
}

/* -------------------------------------------------------------------------- */
/*                                内部工具                                     */
/* -------------------------------------------------------------------------- */

/** 单条套话词的最小有效长度（低于该长度极易误伤正常行文）。 */
const MIN_CLICHE_TERM_LENGTH = 2;

/** 评分扣分权重：每一次命中扣 6 分。 */
const SCORE_PENALTY_PER_MATCH = 6;

/** 评分扣分权重：每一个不同的命中词条额外扣 4 分（词表越杂，AI 味越重）。 */
const SCORE_PENALTY_PER_UNIQUE_TERM = 4;

/** 评分扣分权重：每 1 次 / 千字的密度扣 2 分。 */
const SCORE_PENALTY_PER_DENSITY_UNIT = 2;

/** 零命中时的满分。 */
const PERFECT_AI_FLAVOR_SCORE = 100;

/**
 * 合并内置词表与调用方追加词表：去空白、去重、过滤空串与过短词条。
 * 保留调用方原有顺序（先内置后追加），保证「同分排序」结果可复现。
 */
function mergeClicheTerms(extraForbidden: readonly string[]): readonly string[] {
  const merged = new Set<string>();

  for (const term of [...DEFAULT_AI_CLICHE_PATTERNS, ...extraForbidden]) {
    const normalized = term.trim();
    if (normalized.length < MIN_CLICHE_TERM_LENGTH) {
      continue;
    }
    merged.add(normalized);
  }

  return [...merged];
}

/** 统计单个词条在文本中的出现次数（不重叠、区分大小写，适合中文词条）。 */
function countOccurrences(text: string, term: string): number {
  let count = 0;
  let cursor = text.indexOf(term);

  while (cursor !== -1) {
    count += 1;
    cursor = text.indexOf(term, cursor + term.length);
  }

  return count;
}

/** 保留两位小数（避免浮点尾差导致前后端展示不一致）。 */
function roundTo2(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * 由命中统计推导 0–100 洁净度评分。
 *
 * 扣分模型（确定性，便于测试与前端复算）：
 * `100 - 总命中数 × 6 - 去重命中词数 × 4 - 千字密度 × 2`，四舍五入后夹紧到 `[0, 100]`。
 */
function computeAiFlavorScore(input: {
  readonly totalMatches: number;
  readonly uniqueTermCount: number;
  readonly clicheDensityPer1k: number;
}): number {
  if (input.totalMatches === 0) {
    return PERFECT_AI_FLAVOR_SCORE;
  }

  const penalty =
    input.totalMatches * SCORE_PENALTY_PER_MATCH +
    input.uniqueTermCount * SCORE_PENALTY_PER_UNIQUE_TERM +
    input.clicheDensityPer1k * SCORE_PENALTY_PER_DENSITY_UNIT;

  const score = Math.round(PERFECT_AI_FLAVOR_SCORE - penalty);

  if (score < 0) {
    return 0;
  }
  return Math.min(PERFECT_AI_FLAVOR_SCORE, score);
}

/* -------------------------------------------------------------------------- */
/*                                对外扫描入口                                  */
/* -------------------------------------------------------------------------- */

/**
 * 扫描文本中的 AI 腔套话，输出命中统计与 0–100 洁净度评分。
 *
 * @param text 待扫描正文（可包含任意字符；空文本返回零命中与满分）
 * @param extraForbidden 追加词表（如参考蓝图声明的 `forbiddenCliches`），自动去重去短词
 *
 * @example
 * scanAiCliches('他不由得深吸一口气。');
 * // => { totalMatches: 2, uniqueCliches: ['不由得', '深吸一口气'], aiFlavorScore: 78, ... }
 */
export function scanAiCliches(
  text: string,
  extraForbidden: readonly string[] = [],
): AiClicheScanResult {
  const wordCount = countNovelWords(text);
  const matchesByTerm: Record<string, number> = {};
  let totalMatches = 0;

  for (const term of mergeClicheTerms(extraForbidden)) {
    const occurrences = countOccurrences(text, term);
    if (occurrences === 0) {
      continue;
    }
    matchesByTerm[term] = occurrences;
    totalMatches += occurrences;
  }

  const uniqueCliches = Object.keys(matchesByTerm).sort((left, right) => {
    const diff = (matchesByTerm[right] ?? 0) - (matchesByTerm[left] ?? 0);
    if (diff !== 0) {
      return diff;
    }
    // 命中次数相同时按词条升序，保证跨环境结果一致
    return left < right ? -1 : left > right ? 1 : 0;
  });

  const clicheDensityPer1k =
    wordCount === 0 ? 0 : roundTo2((totalMatches * 1000) / wordCount);

  return {
    wordCount,
    matchesByTerm,
    totalMatches,
    uniqueCliches,
    clicheDensityPer1k,
    aiFlavorScore: computeAiFlavorScore({
      totalMatches,
      uniqueTermCount: uniqueCliches.length,
      clicheDensityPer1k,
    }),
  };
}
