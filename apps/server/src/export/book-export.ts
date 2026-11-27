import {
  EXPORT_FORMAT_META,
  type ExportFormat,
} from '@fanxiaoshuo/shared';
import type { BookRecord, ChapterRecord, VolumeRecord } from '../repositories/types.js';

/**
 * 整本导出渲染（纯函数，便于单元测试）。
 *
 * 输入必须是「已按卷 `sortOrder` 升序 + 卷内章 `sortOrder` 升序」排好序、
 * 且已剔除软删节点的数据（排序与过滤由路由层依据仓储结果完成）。
 */

export interface BookExportVolumeNode {
  readonly volume: VolumeRecord;
  readonly chapters: readonly ChapterRecord[];
}

export interface BookExportInput {
  readonly book: BookRecord;
  readonly volumes: readonly BookExportVolumeNode[];
  /** `volumeId` 为 null 的未分卷章节 */
  readonly ungroupedChapters: readonly ChapterRecord[];
}

/** 章节正文归一化：去掉行尾空白与多余空段落，保留段落间隔。 */
function normalizeChapterBody(contentText: string): string {
  return contentText
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function collectBlocks(input: BookExportInput, format: ExportFormat): string[] {
  const blocks: string[] = [];
  const { book } = input;

  if (format === 'md') {
    blocks.push(`# ${book.title}`);
  } else {
    blocks.push(book.title);
  }

  const synopsis = book.synopsis.trim();
  if (synopsis.length > 0) {
    blocks.push(synopsis);
  }

  const pushChapter = (chapter: ChapterRecord): void => {
    const heading =
      format === 'md' ? `### ${chapter.title}` : chapter.title;
    blocks.push(heading);
    const body = normalizeChapterBody(chapter.contentText);
    if (body.length > 0) {
      blocks.push(body);
    }
  };

  const pushVolume = (node: BookExportVolumeNode, index: number): void => {
    const heading =
      format === 'md' ? `## ${node.volume.title}` : `第 ${index + 1} 卷 ${node.volume.title}`;
    blocks.push(heading);
    for (const chapter of node.chapters) {
      pushChapter(chapter);
    }
  };

  input.volumes.forEach(pushVolume);
  input.ungroupedChapters.forEach(pushChapter);

  return blocks;
}

/** 章节标题规范化：已带「第X章」前缀时保留原样，否则自动补 `第${seq}章 `。 */
const CHAPTER_HEADING_PATTERN = /^第[\d零一二三四五六七八九十百千万两]+章/;

/** 首行缩进（两个全角空格，番茄 / 起点平台排版规范）。 */
const PARAGRAPH_INDENT = '　　';

/** 去除段落原有的首行空白（含全角空格），避免缩进重复叠加。 */
function stripLeadingIndent(value: string): string {
  return value.replace(/^[\s　]+/, '').trimEnd();
}

/** 正文 → 已去除空行的段落列表（每段已剔除原有首行缩进）。 */
function splitParagraphs(contentText: string): string[] {
  return contentText
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map(stripLeadingIndent)
    .filter((line) => line.length > 0);
}

/** 章节标题智能规范化（平台排版导出共用）。 */
function normalizeChapterHeading(seq: number, title: string): string {
  const trimmed = title.trim();
  if (CHAPTER_HEADING_PATTERN.test(trimmed)) {
    return trimmed;
  }
  if (trimmed.length === 0) {
    return `第${seq}章`;
  }
  return `第${seq}章 ${trimmed}`;
}

/** 按阅读顺序展开章节（卷内先，再接未分卷章节），同时给出全局序号。 */
function enumerateChapters(
  input: BookExportInput,
): { chapter: ChapterRecord; seq: number }[] {
  const flattened: { chapter: ChapterRecord; seq: number }[] = [];
  let seq = 0;
  for (const node of input.volumes) {
    for (const chapter of node.chapters) {
      seq += 1;
      flattened.push({ chapter, seq });
    }
  }
  for (const chapter of input.ungroupedChapters) {
    seq += 1;
    flattened.push({ chapter, seq });
  }
  return flattened;
}

/** 书头信息（仅输出非空字段）。 */
function buildPlatformHeader(input: BookExportInput): string[] {
  const header: string[] = [];
  const title = input.book.title.trim();
  const author = input.book.authorPenName.trim();
  const synopsis = input.book.synopsis.trim();
  if (title.length > 0) {
    header.push(`书名：${title}`);
  }
  if (author.length > 0) {
    header.push(`作者：${author}`);
  }
  if (synopsis.length > 0) {
    header.push(`简介：${synopsis}`);
  }
  return header;
}

/** 单章渲染（`paragraphSeparator` 为段落间分隔符）。 */
function renderPlatformChapter(
  chapter: ChapterRecord,
  seq: number,
  paragraphSeparator: string,
): string {
  const parts: string[] = [normalizeChapterHeading(seq, chapter.title)];
  const paragraphs = splitParagraphs(chapter.contentText);
  if (paragraphs.length > 0) {
    parts.push(
      paragraphs.map((paragraph) => `${PARAGRAPH_INDENT}${paragraph}`).join(paragraphSeparator),
    );
  }
  return parts.join('\n\n');
}

/**
 * 番茄小说排版（`fanqie`）：
 * - 书头信息（非空才输出）；
 * - 章节标题智能规范化；
 * - 每段全角首行缩进 + 段间空行（适配番茄作家后台阅读节奏）。
 *
 * `txt` / `md` 完全不受影响（`renderBookExport` 会先行拦截）。
 */
function renderFanqie(input: BookExportInput): string {
  const blocks: string[] = [...buildPlatformHeader(input)];
  for (const { chapter, seq } of enumerateChapters(input)) {
    blocks.push(renderPlatformChapter(chapter, seq, '\n\n'));
  }
  return `${blocks.join('\n\n')}\n`;
}

/**
 * 起点中文网排版（`qidian`）：
 * - 书头信息（非空才输出）；
 * - 分卷分隔标题 `=== 第N卷 卷名 ===`；
 * - 章节标题智能规范化，正文段落全角缩进且段间使用单换行（紧凑排版）。
 */
function renderQidian(input: BookExportInput): string {
  const blocks: string[] = [...buildPlatformHeader(input)];
  let seq = 0;

  input.volumes.forEach((node, index) => {
    blocks.push(`=== 第${index + 1}卷 ${node.volume.title.trim()} ===`);
    for (const chapter of node.chapters) {
      seq += 1;
      blocks.push(renderPlatformChapter(chapter, seq, '\n'));
    }
  });

  for (const chapter of input.ungroupedChapters) {
    seq += 1;
    blocks.push(renderPlatformChapter(chapter, seq, '\n'));
  }

  return `${blocks.join('\n\n')}\n`;
}

/** 渲染整本导出文本（TXT / Markdown / 番茄排版 / 起点排版），末尾统一以单个换行收尾。 */
export function renderBookExport(input: BookExportInput, format: ExportFormat): string {
  if (format === 'fanqie') {
    return renderFanqie(input);
  }
  if (format === 'qidian') {
    return renderQidian(input);
  }
  return `${collectBlocks(input, format).join('\n\n')}\n`;
}

/** RFC 5987 `ext-value` 编码（`'`、`(`、`)`、`*` 也需百分号编码）。 */
function encodeRfc5987(value: string): string {
  return encodeURIComponent(value).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/** 导出文件名（`<书名><平台后缀>.<ext>`；`txt` / `md` 的 `fileSuffix` 为空串，文件名零改动）。 */
export function buildExportFileName(title: string, format: ExportFormat): string {
  const safeTitle = title.trim().length > 0 ? title.trim() : 'book';
  const meta = EXPORT_FORMAT_META[format];
  return `${safeTitle}${meta.fileSuffix}.${meta.extension}`;
}

/**
 * 构造 `Content-Disposition`：
 * `attachment; filename="book.txt"; filename*=UTF-8''<encoded>`。
 * ASCII 回退名保证老客户端也能正确落盘，中文名经 RFC 5987 编码。
 */
export function buildContentDisposition(title: string, format: ExportFormat): string {
  const fallback = `book.${EXPORT_FORMAT_META[format].extension}`;
  const encoded = encodeRfc5987(buildExportFileName(title, format));
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}
