import {
  MAX_REFERENCE_CATALOG_BATCH,
  MAX_REFERENCE_CHAPTERS_PER_IMPORT,
  REFERENCE_PLATFORM_ALIASES,
  REFERENCE_PLATFORMS,
  type ReferencePlatform,
} from '../constants/library.js';
import type { ImportReferenceCatalogItem } from '../schemas/library.js';
import { countNovelWords } from './word-count.js';

/**
 * 参考书库纯函数解析工具（零 I/O、零外部依赖，前后端与 Worker 均可复用）。
 *
 * 1. `splitReferenceTextChapters`：中文章节智能切分（TXT / Markdown / EPUB 提取文本通用）；
 * 2. `normalizeReferencePlatform`：中英文平台别名归一（番茄 / 起点 / 晋江 / 纵横）；
 * 3. `parseReferenceCatalogCsv`：RFC 4180 兼容的市场书单 CSV 解析器。
 *
 * 全部实现均为 Clean-room 原创，不依赖任何外部解析库。
 */

/* -------------------------------------------------------------------------- */
/*                              中文章节智能切分                                */
/* -------------------------------------------------------------------------- */

/** 切分出的样章（`wordCount` 由 `countNovelWords` 统一口径统计）。 */
export interface ReferenceTextChapter {
  readonly title: string;
  readonly contentText: string;
  readonly wordCount: number;
}

/** `splitReferenceTextChapters` 选项。 */
export interface SplitReferenceTextChaptersOptions {
  /** 章节数上限（默认 `MAX_REFERENCE_CHAPTERS_PER_IMPORT`，超出截断） */
  readonly maxChapters?: number;
  /** 全文无任何章节标题时的兜底标题（默认「正文」） */
  readonly fallbackTitle?: string;
}

/** 全文无标题时的默认章节标题。 */
const DEFAULT_FALLBACK_TITLE = '正文';

/** 首个章节标题之前的内容超过该字数时，归为「序章 / 引言」。 */
const PREAMBLE_MIN_WORDS = 50;

/** 序章章节标题。 */
const PREAMBLE_TITLE = '序章 / 引言';

/** 全文无标题且超过该字数时，按段落自动分片。 */
const AUTO_SPLIT_THRESHOLD_WORDS = 15_000;

/** 自动分片时单片目标字数。 */
const AUTO_SPLIT_CHUNK_WORDS = 4_000;

/** 章节标题长度上限（与 `REFERENCE_TITLE_MAX_LENGTH` 对齐）。 */
const CHAPTER_TITLE_MAX_LENGTH = 200;

/**
 * 章节标题识别：
 * - 中文网文：`第X章 / 回 / 节 / 卷 / 集 / 部`（X 支持中文数字与阿拉伯数字）
 * - 英文：`Chapter N`
 * - Markdown 一至三级标题：`# ` / `## ` / `### `
 */
const CHAPTER_HEADING_PATTERN =
  /^(?:第[零一二三四五六七八九十百千万两0-9]{1,8}[章节回卷集部][^\n]{0,60}|chapter\s+\d+[^\n]{0,60}|#{1,3}\s+[^\n]{1,60})$/i;

/** 归一化换行（CRLF / CR → LF）并剥离 BOM。 */
function normalizeRawText(rawText: string): string {
  return rawText.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
}

/** 章节标题清理：剥离 Markdown 标记、压缩空白、截断超长标题。 */
function cleanChapterTitle(line: string): string {
  const stripped = line
    .replace(/^#{1,3}\s*/, '')
    .replace(/\s+/g, ' ')
    .trim();
  return stripped.slice(0, CHAPTER_TITLE_MAX_LENGTH);
}

/** 组装样章并按统一口径统计字数。 */
function buildChapter(title: string, contentText: string): ReferenceTextChapter {
  return {
    title,
    contentText,
    wordCount: countNovelWords(contentText),
  };
}

/** 章节数上限归一：非法值回退默认值，且不允许超过全局上限。 */
function resolveMaxChapters(maxChapters: number | undefined): number {
  if (typeof maxChapters !== 'number' || !Number.isFinite(maxChapters) || maxChapters < 1) {
    return MAX_REFERENCE_CHAPTERS_PER_IMPORT;
  }
  return Math.min(Math.floor(maxChapters), MAX_REFERENCE_CHAPTERS_PER_IMPORT);
}

/** 超长无标题全文：按段落聚合分片，每片目标约 4,000 字。 */
function splitLongTextByParagraphs(
  body: string,
  fallbackTitle: string,
  maxChapters: number,
): ReferenceTextChapter[] {
  const blocks = body
    .split(/\n\s*\n/)
    .map((block) => block.trim())
    .filter((block) => block.length > 0);
  const units =
    blocks.length > 1
      ? blocks
      : body
          .split('\n')
          .map((line) => line.trim())
          .filter((line) => line.length > 0);

  const chunks: string[] = [];
  let buffer: string[] = [];
  let bufferedWords = 0;
  for (const unit of units) {
    buffer.push(unit);
    bufferedWords += countNovelWords(unit);
    if (bufferedWords >= AUTO_SPLIT_CHUNK_WORDS) {
      chunks.push(buffer.join('\n\n'));
      buffer = [];
      bufferedWords = 0;
    }
  }
  if (buffer.length > 0) {
    chunks.push(buffer.join('\n\n'));
  }

  return chunks
    .slice(0, maxChapters)
    .map((chunk, index) => buildChapter(`${fallbackTitle}（第 ${index + 1} 部分）`, chunk));
}

/**
 * 中文章节智能切分。
 *
 * 行为约定：
 * 1. 先归一化 CRLF → LF 并剥离 BOM；
 * 2. 命中章节标题（`第X章` / `Chapter N` / Markdown `#..###`）即开新章；
 * 3. 首个标题之前若有超过 50 字内容，自动归为「序章 / 引言」；
 * 4. 全文没有任何标题时整篇作为 1 章（超过 15,000 字则按段落自动分片）；
 * 5. 纯空白章节一律丢弃，最终章节数不超过 `MAX_REFERENCE_CHAPTERS_PER_IMPORT`。
 */
export function splitReferenceTextChapters(
  rawText: string,
  options: SplitReferenceTextChaptersOptions = {},
): ReferenceTextChapter[] {
  const maxChapters = resolveMaxChapters(options.maxChapters);
  const fallbackTitle = options.fallbackTitle?.trim() || DEFAULT_FALLBACK_TITLE;
  const text = normalizeRawText(rawText ?? '');

  if (text.trim().length === 0) {
    return [];
  }

  interface ChapterDraft {
    title: string | null;
    lines: string[];
  }

  const drafts: ChapterDraft[] = [];
  let current: ChapterDraft | null = null;
  let sawHeading = false;

  for (const line of text.split('\n')) {
    const candidate = line.trim();
    if (candidate.length > 0 && CHAPTER_HEADING_PATTERN.test(candidate)) {
      sawHeading = true;
      current = { title: cleanChapterTitle(candidate), lines: [] };
      drafts.push(current);
      continue;
    }
    if (current === null) {
      current = { title: null, lines: [] };
      drafts.push(current);
    }
    current.lines.push(line);
  }

  const chapters: ReferenceTextChapter[] = [];
  for (const draft of drafts) {
    const body = draft.lines.join('\n').trim();
    if (body.length === 0) {
      continue;
    }
    if (draft.title === null) {
      // 首个标题之前的前置内容：太短视为封面 / 版权等噪声直接丢弃
      if (countNovelWords(body) < PREAMBLE_MIN_WORDS) {
        continue;
      }
      chapters.push(buildChapter(PREAMBLE_TITLE, body));
      continue;
    }
    chapters.push(buildChapter(draft.title, body));
  }

  if (sawHeading) {
    return chapters.slice(0, maxChapters);
  }

  const wholeText = text.trim();
  if (countNovelWords(wholeText) <= AUTO_SPLIT_THRESHOLD_WORDS) {
    return [buildChapter(fallbackTitle, wholeText)].slice(0, maxChapters);
  }
  return splitLongTextByParagraphs(wholeText, fallbackTitle, maxChapters);
}

/* -------------------------------------------------------------------------- */
/*                                平台别名归一                                  */
/* -------------------------------------------------------------------------- */

/** 平台别名归一化：小写、去空白 / 下划线 / 连字符。 */
function normalizePlatformKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[\s_\-]+/g, '');
}

/**
 * 平台风味归一：支持中英文别名（番茄 / 番茄小说 → `fanqie`、
 * 起点 / 起点中文网 → `qidian`、晋江 → `jjwxc`、纵横 → `zongheng`）。
 * 无法识别时回退 `fallback`（默认 `other`）。
 */
export function normalizeReferencePlatform(
  raw: string,
  fallback: ReferencePlatform = 'other',
): ReferencePlatform {
  const key = normalizePlatformKey(raw ?? '');
  if (key.length === 0) {
    return fallback;
  }
  if ((REFERENCE_PLATFORMS as readonly string[]).includes(key)) {
    return key as ReferencePlatform;
  }
  const alias = (REFERENCE_PLATFORM_ALIASES as Record<string, ReferencePlatform | undefined>)[key];
  return alias ?? fallback;
}

/* -------------------------------------------------------------------------- */
/*                             书单 CSV 解析器                                 */
/* -------------------------------------------------------------------------- */

/** CSV 解析结果（判别式联合：错误信息为中文可读提示）。 */
export type ReferenceCatalogParseResult =
  | { readonly ok: true; readonly items: ImportReferenceCatalogItem[] }
  | { readonly ok: false; readonly error: string };

/** 书单可识别的列语义。 */
type ReferenceCatalogColumn =
  | 'title'
  | 'author'
  | 'platform'
  | 'genre'
  | 'tags'
  | 'synopsis'
  | 'wordCountHint'
  | 'rating'
  | 'heatScore'
  | 'statusLabel'
  | 'notes';

/** 中英文表头别名映射（键为归一化后的表头文本）。 */
const CATALOG_HEADER_ALIASES: Record<string, ReferenceCatalogColumn> = {
  title: 'title',
  书名: 'title',
  作品: 'title',
  作品名: 'title',
  名称: 'title',
  author: 'author',
  作者: 'author',
  笔名: 'author',
  platform: 'platform',
  平台: 'platform',
  站点: 'platform',
  来源平台: 'platform',
  genre: 'genre',
  题材: 'genre',
  分类: 'genre',
  类型: 'genre',
  tags: 'tags',
  标签: 'tags',
  关键词: 'tags',
  synopsis: 'synopsis',
  简介: 'synopsis',
  内容简介: 'synopsis',
  wordcount: 'wordCountHint',
  wordcounthint: 'wordCountHint',
  字数: 'wordCountHint',
  总字数: 'wordCountHint',
  rating: 'rating',
  评分: 'rating',
  得分: 'rating',
  heatscore: 'heatScore',
  热度: 'heatScore',
  收藏: 'heatScore',
  人气: 'heatScore',
  statuslabel: 'statusLabel',
  状态: 'statusLabel',
  连载状态: 'statusLabel',
  notes: 'notes',
  备注: 'notes',
  说明: 'notes',
};

/** 表头归一化：去 BOM / 空白 / 下划线 / 连字符并转小写。 */
function normalizeHeaderCell(cell: string): string {
  return cell
    .replace(/^\uFEFF/, '')
    .trim()
    .toLowerCase()
    .replace(/[\s_\-]+/g, '');
}

/**
 * RFC 4180 兼容的行解析：支持双引号包裹字段、字段内逗号与换行、
 * 转义双引号 `""`，并容忍行尾多余的 `\r`。
 */
function parseCsvRows(csvText: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let index = 0; index < csvText.length; index += 1) {
    const char = csvText.charAt(index);

    if (inQuotes) {
      if (char === '"') {
        if (csvText.charAt(index + 1) === '"') {
          field += '"';
          index += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += char;
      }
      continue;
    }

    if (char === '"') {
      inQuotes = true;
      continue;
    }
    if (char === ',') {
      row.push(field);
      field = '';
      continue;
    }
    if (char === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      continue;
    }
    field += char;
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  return rows;
}

/** 解析「字数」列：支持 `120000`、`12,000`、`120万`、`12.5w` 等写法。 */
function parseWordCountHint(raw: string): number | undefined {
  const cleaned = raw.replace(/[,，\s]/g, '');
  if (cleaned.length === 0) {
    return undefined;
  }
  const wan = /^(\d+(?:\.\d+)?)(?:万|[wW])/.exec(cleaned);
  if (wan?.[1]) {
    return Math.round(Number(wan[1]) * 10_000);
  }
  const plain = /^(\d+(?:\.\d+)?)/.exec(cleaned);
  if (!plain?.[1]) {
    return undefined;
  }
  const value = Math.round(Number(plain[1]));
  return Number.isFinite(value) && value >= 0 ? value : undefined;
}

/** 解析「评分」列：0–10 的有限数，非法值返回 undefined。 */
function parseRating(raw: string): number | undefined {
  const cleaned = raw.replace(/[,，\s]/g, '').replace(/分$/, '');
  if (cleaned.length === 0) {
    return undefined;
  }
  const value = Number(cleaned);
  if (!Number.isFinite(value) || value < 0 || value > 10) {
    return undefined;
  }
  return value;
}

/** 拆分「标签」列：支持中英文逗号 / 顿号 / 分号 / 竖线 / 斜杠分隔，去重并限长。 */
function splitTags(raw: string): string[] {
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const part of raw.split(/[,，、|;；]+|\s*\/\s*/)) {
    const tag = part.trim().slice(0, 30);
    if (tag.length === 0 || seen.has(tag)) {
      continue;
    }
    seen.add(tag);
    tags.push(tag);
  }
  return tags.slice(0, 20);
}

/** 单元格取值（越界返回空串）。 */
function cellAt(row: readonly string[], index: number | undefined): string {
  if (index === undefined) {
    return '';
  }
  return (row[index] ?? '').trim();
}

/**
 * 解析市场书单 CSV（RFC 4180），返回可直接持久化的书单条目。
 *
 * 表头支持中英文别名（`书名` / `title`、`作者` / `author`、`平台` / `platform`、
 * `题材` / `分类` / `genre`、`标签` / `tags`、`简介` / `synopsis`、`字数` / `wordCountHint`、
 * `评分` / `rating`、`热度` / `heatScore`、`状态` / `statusLabel`、`备注` / `notes`）。
 * 空表、缺少书名列、超过 100 条或全部书名为空时返回中文错误信息。
 */
export function parseReferenceCatalogCsv(
  csvText: string,
  defaultPlatform: ReferencePlatform = 'other',
): ReferenceCatalogParseResult {
  const text = (csvText ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const rows = parseCsvRows(text).filter((row) => row.some((cell) => cell.trim().length > 0));

  if (rows.length === 0) {
    return { ok: false, error: '书单内容为空，请检查文件或粘贴的文本' };
  }

  const headerRow = rows[0] ?? [];
  const columnIndex = new Map<ReferenceCatalogColumn, number>();
  headerRow.forEach((cell, index) => {
    const column = CATALOG_HEADER_ALIASES[normalizeHeaderCell(cell)];
    if (column && !columnIndex.has(column)) {
      columnIndex.set(column, index);
    }
  });

  if (!columnIndex.has('title')) {
    return { ok: false, error: '缺少「书名 / title」列，请检查书单表头' };
  }

  const dataRows = rows.slice(1);
  if (dataRows.length === 0) {
    return { ok: false, error: '书单只有表头行，没有可导入的数据' };
  }
  if (dataRows.length > MAX_REFERENCE_CATALOG_BATCH) {
    return {
      ok: false,
      error: `书单最多一次导入 ${MAX_REFERENCE_CATALOG_BATCH} 条（当前 ${dataRows.length} 条），请拆分后重试`,
    };
  }

  const items: ImportReferenceCatalogItem[] = [];
  for (const row of dataRows) {
    const title = cellAt(row, columnIndex.get('title')).slice(0, 200);
    if (title.length === 0) {
      continue;
    }
    const wordCountHint = parseWordCountHint(cellAt(row, columnIndex.get('wordCountHint')));
    const rating = parseRating(cellAt(row, columnIndex.get('rating')));
    const heatScore = cellAt(row, columnIndex.get('heatScore')).slice(0, 64);
    const statusLabel = cellAt(row, columnIndex.get('statusLabel')).slice(0, 64);
    const notes = cellAt(row, columnIndex.get('notes')).slice(0, 1_000);

    items.push({
      title,
      author: cellAt(row, columnIndex.get('author')).slice(0, 120),
      platform: normalizeReferencePlatform(
        cellAt(row, columnIndex.get('platform')),
        defaultPlatform,
      ),
      genre: cellAt(row, columnIndex.get('genre')).slice(0, 80),
      tags: splitTags(cellAt(row, columnIndex.get('tags'))),
      synopsis: cellAt(row, columnIndex.get('synopsis')).slice(0, 5_000),
      ...(wordCountHint === undefined ? {} : { wordCountHint }),
      ...(rating === undefined ? {} : { rating }),
      ...(heatScore.length === 0 ? {} : { heatScore }),
      ...(statusLabel.length === 0 ? {} : { statusLabel }),
      ...(notes.length === 0 ? {} : { notes }),
    });
  }

  if (items.length === 0) {
    return { ok: false, error: '书单中没有可导入的有效条目（书名列不能为空）' };
  }

  return { ok: true, items };
}
