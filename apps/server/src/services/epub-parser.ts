import { inflateRawSync } from 'node:zlib';
import {
  API_ERROR_CODES,
  MAX_REFERENCE_CHAPTERS_PER_IMPORT,
  countNovelWords,
} from '@fanxiaoshuo/shared';
import { ApiError } from '../errors.js';

/**
 * 零外部依赖的标准 EPUB 解析器（Node 22 内置 `node:zlib`）。
 *
 * 解析链路：ZIP EOCD → Central Directory → Local File Header → `META-INF/container.xml`
 * → OPF `metadata`（`dc:title` / `dc:creator`）与 `manifest` / `spine`
 * → 依序提取 XHTML 正文 → 剥离标签与解码 HTML 实体 → `countNovelWords` 统计字数。
 *
 * 安全防御（全部在解压前 / 解压中生效）：
 * - 仅接受 Store（0）与 Deflate（8）两种压缩方式；
 * - 拒绝加密条目、路径遍历（`..` / 绝对路径 / 盘符）与异常条目数；
 * - 单条目与解压总量均受 16 MB 上限约束，配合 `zlib` 的 `maxOutputLength` 防御解压炸弹；
 * - 章节数不超过 `MAX_REFERENCE_CHAPTERS_PER_IMPORT`。
 *
 * 任何非法压缩包、非 EPUB、缺少 OPF 或解析不出有效非空文本章节，
 * 一律抛出 `ApiError(REFERENCE_IMPORT_INVALID)`。
 */

/** 解压总量上限（16 MB）。 */
const MAX_EPUB_DECOMPRESSED_BYTES = 16 * 1024 * 1024;

/** 单条目解压上限（16 MB）。 */
const MAX_EPUB_ENTRY_BYTES = MAX_EPUB_DECOMPRESSED_BYTES;

/** 中央目录条目数上限（防御异常压缩包）。 */
const MAX_EPUB_ENTRIES = 10_000;

/** ZIP 签名常量。 */
const ZIP_EOCD_SIGNATURE = 0x0605_4b50;
const ZIP_CENTRAL_SIGNATURE = 0x0201_4b50;
const ZIP_LOCAL_SIGNATURE = 0x0403_4b50;

/** EOCD 固定长度（不含可变注释）。 */
const ZIP_EOCD_MIN_LENGTH = 22;

/** 单个中央目录记录固定长度（不含名称 / 扩展 / 注释）。 */
const ZIP_CENTRAL_MIN_LENGTH = 46;

/** 单个本地文件头固定长度（不含名称 / 扩展）。 */
const ZIP_LOCAL_MIN_LENGTH = 30;

/** 解析出的章节（`wordCount` 由 `countNovelWords` 统一口径统计）。 */
export interface ParsedEpubChapter {
  readonly title: string;
  readonly contentText: string;
  readonly wordCount: number;
}

/** EPUB 解析结果。 */
export interface ParsedEpub {
  readonly title: string;
  readonly author: string;
  readonly chapters: ParsedEpubChapter[];
}

function invalidEpub(message: string, cause?: unknown): ApiError {
  return new ApiError(
    API_ERROR_CODES.REFERENCE_IMPORT_INVALID,
    message,
    cause === undefined ? {} : { cause },
  );
}

/* -------------------------------------------------------------------------- */
/*                                HTML 实体解码                                */
/* -------------------------------------------------------------------------- */

/** 常见命名实体（覆盖网文 XHTML 中出现的全部基础实体）。 */
const NAMED_ENTITIES: Record<string, string> = {
  nbsp: ' ',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  hellip: '…',
  mdash: '—',
  ndash: '–',
  ldquo: '“',
  rdquo: '”',
  lsquo: '‘',
  rsquo: '’',
  middot: '·',
  bull: '•',
  copy: '©',
  reg: '®',
};

/** 解码 HTML / XML 实体（命名实体 + 十进制 + 十六进制数字实体）。 */
function decodeEntities(text: string): string {
  return text.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g, (match, body: string) => {
    if (body.startsWith('#x') || body.startsWith('#X')) {
      const codePoint = Number.parseInt(body.slice(2), 16);
      return Number.isFinite(codePoint) && codePoint > 0 && codePoint <= 0x10_ffff
        ? safeFromCodePoint(codePoint)
        : match;
    }
    if (body.startsWith('#')) {
      const codePoint = Number.parseInt(body.slice(1), 10);
      return Number.isFinite(codePoint) && codePoint > 0 && codePoint <= 0x10_ffff
        ? safeFromCodePoint(codePoint)
        : match;
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? match;
  });
}

/** `String.fromCodePoint` 的防御包装（拒绝代理区码点）。 */
function safeFromCodePoint(codePoint: number): string {
  if (codePoint >= 0xd8_00 && codePoint <= 0xdf_ff) {
    return '';
  }
  try {
    return String.fromCodePoint(codePoint);
  } catch {
    return '';
  }
}

/* -------------------------------------------------------------------------- */
/*                                  HTML 提取                                  */
/* -------------------------------------------------------------------------- */

/** 去除标签并归一空白，用于书名 / 作者 / 章节标题。 */
function cleanInlineText(raw: string): string {
  return decodeEntities(raw.replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

/** 从 XHTML 中提取 `<h1>` / `<h2>` / `<title>` 作为章节名（按优先级）。 */
function extractChapterTitle(html: string): string {
  for (const tag of ['h1', 'h2', 'title']) {
    const match = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i').exec(html);
    const text = match?.[1] ? cleanInlineText(match[1]) : '';
    if (text.length > 0) {
      return text.slice(0, 200);
    }
  }
  return '';
}

/** 把 XHTML 正文转换为纯文本（保留段落换行）。 */
function extractChapterText(html: string): string {
  const cleaned = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
    .replace(/<head\b[\s\S]*?<\/head>/gi, ' ')
    // 块级元素与 `<br>` 先转换成换行标记，避免段落粘成一行。
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|h[1-6]|li|tr|blockquote|section|article|figure|figcaption)>/gi, '\n')
    .replace(/<(?:p|div|h[1-6]|li|tr|blockquote|section|article|figure|figcaption)\b[^>]*>/gi, '')
    .replace(/<[^>]*>/g, '');

  return decodeEntities(cleaned)
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t\f\v]+/g, ' ').trim())
    .filter((line) => line.length > 0)
    .join('\n')
    .trim();
}

/** 读取标签属性值（双引号 / 单引号均兼容）。 */
function readAttribute(tag: string, name: string): string {
  const match = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(tag);
  return (match?.[1] ?? match?.[2] ?? '').trim();
}

/* -------------------------------------------------------------------------- */
/*                                  ZIP 解析                                   */
/* -------------------------------------------------------------------------- */

interface ZipEntry {
  readonly name: string;
  readonly compressionMethod: number;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly localHeaderOffset: number;
}

/** 判断路径是否安全（拒绝绝对路径、盘符与 `..` 路径遍历）。 */
function isSafeArchivePath(name: string): boolean {
  if (name.length === 0 || name.startsWith('/') || /^[A-Za-z]:/.test(name)) {
    return false;
  }
  return !name.split('/').some((segment) => segment === '..');
}

/** 从缓冲区尾部定位 EOCD。 */
function findEndOfCentralDirectory(buffer: Buffer): number {
  if (buffer.length < ZIP_EOCD_MIN_LENGTH) {
    throw invalidEpub('文件不是有效的 EPUB 压缩包（长度不足）。');
  }
  const maxCommentLength = 0xff_ff;
  const start = Math.max(0, buffer.length - ZIP_EOCD_MIN_LENGTH - maxCommentLength);
  for (let offset = buffer.length - ZIP_EOCD_MIN_LENGTH; offset >= start; offset -= 1) {
    if (buffer.readUInt32LE(offset) === ZIP_EOCD_SIGNATURE) {
      return offset;
    }
  }
  throw invalidEpub('文件不是有效的 EPUB 压缩包（未找到 ZIP 目录末尾记录）。');
}

/** 解压缩单个条目（Store / Deflate），带解压炸弹防御。 */
function inflateEntry(buffer: Buffer, entry: ZipEntry): Buffer {
  if (entry.uncompressedSize > MAX_EPUB_ENTRY_BYTES) {
    throw invalidEpub(`EPUB 内条目「${entry.name}」解压后超过 16 MB 上限，已拒绝解析。`);
  }
  if (entry.localHeaderOffset + ZIP_LOCAL_MIN_LENGTH > buffer.length) {
    throw invalidEpub('EPUB 压缩包结构损坏（本地文件头越界）。');
  }
  if (buffer.readUInt32LE(entry.localHeaderOffset) !== ZIP_LOCAL_SIGNATURE) {
    throw invalidEpub('EPUB 压缩包结构损坏（本地文件头签名非法）。');
  }

  const nameLength = buffer.readUInt16LE(entry.localHeaderOffset + 26);
  const extraLength = buffer.readUInt16LE(entry.localHeaderOffset + 28);
  const dataStart = entry.localHeaderOffset + ZIP_LOCAL_MIN_LENGTH + nameLength + extraLength;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataStart > buffer.length || dataEnd > buffer.length) {
    throw invalidEpub('EPUB 压缩包结构损坏（条目数据越界）。');
  }
  const data = buffer.subarray(dataStart, dataEnd);

  if (entry.compressionMethod === 0) {
    if (data.length > MAX_EPUB_ENTRY_BYTES) {
      throw invalidEpub(`EPUB 内条目「${entry.name}」超过 16 MB 上限，已拒绝解析。`);
    }
    return Buffer.from(data);
  }
  if (entry.compressionMethod === 8) {
    try {
      return inflateRawSync(data, { maxOutputLength: MAX_EPUB_ENTRY_BYTES });
    } catch (error) {
      throw invalidEpub(`EPUB 内条目「${entry.name}」解压失败，压缩包可能已损坏。`, error);
    }
  }
  throw invalidEpub(`EPUB 使用了不支持的压缩方式（method=${entry.compressionMethod}）。`);
}

/** 读取中央目录，返回按名称索引的条目表。 */
function readCentralDirectory(buffer: Buffer): Map<string, ZipEntry> {
  const eocd = findEndOfCentralDirectory(buffer);
  const totalEntries = buffer.readUInt16LE(eocd + 10);
  const centralDirectorySize = buffer.readUInt32LE(eocd + 12);
  const centralDirectoryOffset = buffer.readUInt32LE(eocd + 16);

  if (totalEntries === 0) {
    throw invalidEpub('EPUB 压缩包为空。');
  }
  if (totalEntries > MAX_EPUB_ENTRIES) {
    throw invalidEpub('EPUB 压缩包条目数量异常（超过 10000 个），已拒绝解析。');
  }
  if (centralDirectoryOffset + centralDirectorySize > buffer.length) {
    throw invalidEpub('EPUB 压缩包结构损坏（中央目录越界）。');
  }

  const entries = new Map<string, ZipEntry>();
  let offset = centralDirectoryOffset;

  for (let index = 0; index < totalEntries; index += 1) {
    if (offset + ZIP_CENTRAL_MIN_LENGTH > buffer.length) {
      throw invalidEpub('EPUB 压缩包结构损坏（中央目录记录越界）。');
    }
    if (buffer.readUInt32LE(offset) !== ZIP_CENTRAL_SIGNATURE) {
      throw invalidEpub('EPUB 压缩包结构损坏（中央目录签名非法）。');
    }

    const flags = buffer.readUInt16LE(offset + 8);
    const compressionMethod = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const uncompressedSize = buffer.readUInt32LE(offset + 24);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localHeaderOffset = buffer.readUInt32LE(offset + 42);

    const nameStart = offset + ZIP_CENTRAL_MIN_LENGTH;
    const nameEnd = nameStart + nameLength;
    if (nameEnd > buffer.length) {
      throw invalidEpub('EPUB 压缩包结构损坏（条目名称越界）。');
    }

    // bit 0 = 加密条目：EPUB 规范禁止加密正文，直接拒绝。
    if ((flags & 0x1) !== 0) {
      throw invalidEpub('EPUB 包含加密条目，无法解析。');
    }

    const rawName = buffer.subarray(nameStart, nameEnd).toString('utf8').replace(/\\/g, '/');
    if (!isSafeArchivePath(rawName)) {
      throw invalidEpub(`EPUB 包含非法路径条目「${rawName.slice(0, 120)}」。`);
    }

    if (!entries.has(rawName)) {
      entries.set(rawName, {
        name: rawName,
        compressionMethod,
        compressedSize,
        uncompressedSize,
        localHeaderOffset,
      });
    }

    offset = nameEnd + extraLength + commentLength;
  }

  return entries;
}

/** 解析路径中的 `.` / `..` 段（返回 null 表示越出压缩包根目录）。 */
function resolveArchivePath(baseDir: string, href: string): string | null {
  const withoutFragment = href.split('#')[0]?.split('?')[0] ?? '';
  let decoded = withoutFragment;
  try {
    decoded = decodeURIComponent(withoutFragment);
  } catch {
    // 非法百分号编码：按原样使用。
  }

  const segments: string[] = [];
  const raw = decoded.startsWith('/')
    ? decoded.slice(1)
    : baseDir.length > 0
      ? `${baseDir}/${decoded}`
      : decoded;

  for (const segment of raw.split('/')) {
    if (segment.length === 0 || segment === '.') {
      continue;
    }
    if (segment === '..') {
      if (segments.length === 0) {
        return null;
      }
      segments.pop();
      continue;
    }
    segments.push(segment);
  }
  return segments.join('/');
}

/* -------------------------------------------------------------------------- */
/*                                EPUB 解析入口                                */
/* -------------------------------------------------------------------------- */

/**
 * 解析标准 EPUB 文件。
 *
 * @throws {ApiError} `REFERENCE_IMPORT_INVALID`（压缩包损坏 / 非 EPUB / 无 OPF / 无有效正文）
 */
export function parseEpubBuffer(buffer: Buffer): ParsedEpub {
  const entries = readCentralDirectory(buffer);
  let decompressedBytes = 0;
  const cache = new Map<string, Buffer>();

  const readEntry = (name: string): Buffer | null => {
    const cached = cache.get(name);
    if (cached) {
      return cached;
    }
    const entry = entries.get(name);
    if (!entry) {
      return null;
    }
    const data = inflateEntry(buffer, entry);
    decompressedBytes += data.length;
    if (decompressedBytes > MAX_EPUB_DECOMPRESSED_BYTES) {
      throw invalidEpub('EPUB 解压后总体积超过 16 MB 上限，已拒绝解析。');
    }
    cache.set(name, data);
    return data;
  };

  // 1. container.xml → OPF 路径。
  const container = readEntry('META-INF/container.xml');
  if (!container) {
    throw invalidEpub('不是标准 EPUB 文件：缺少 META-INF/container.xml。');
  }
  const containerXml = container.toString('utf8');
  const rootfileTag = /<rootfile\b[^>]*>/i.exec(containerXml)?.[0] ?? '';
  const opfPath = readAttribute(rootfileTag, 'full-path');
  if (opfPath.length === 0) {
    throw invalidEpub('EPUB 排版文件缺失：container.xml 未声明 OPF 路径。');
  }

  const normalizedOpfPath = resolveArchivePath('', opfPath);
  if (normalizedOpfPath === null) {
    throw invalidEpub('EPUB 的 OPF 路径非法，已拒绝解析。');
  }
  const opf = readEntry(normalizedOpfPath);
  if (!opf) {
    throw invalidEpub(`EPUB 缺少 OPF 排版文件「${normalizedOpfPath}」。`);
  }
  const opfXml = opf.toString('utf8');
  const opfDir = normalizedOpfPath.includes('/')
    ? normalizedOpfPath.slice(0, normalizedOpfPath.lastIndexOf('/'))
    : '';

  // 2. OPF 元信息。
  const titleMatch = /<(?:[A-Za-z0-9_-]+:)?title\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_-]+:)?title>/i.exec(
    opfXml,
  );
  const creatorMatch =
    /<(?:[A-Za-z0-9_-]+:)?creator\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_-]+:)?creator>/i.exec(opfXml);
  const bookTitle = titleMatch?.[1] ? cleanInlineText(titleMatch[1]).slice(0, 200) : '';
  const bookAuthor = creatorMatch?.[1] ? cleanInlineText(creatorMatch[1]).slice(0, 120) : '';

  // 3. manifest：id → href。
  const manifest = new Map<string, string>();
  const itemPattern = /<(?:[A-Za-z0-9_-]+:)?item\b([^>]*)\/?>/gi;
  for (const match of opfXml.matchAll(itemPattern)) {
    const tag = match[0];
    const id = readAttribute(tag, 'id');
    const href = readAttribute(tag, 'href');
    if (id.length > 0 && href.length > 0) {
      manifest.set(id, href);
    }
  }

  // 4. spine：按阅读顺序提取 XHTML。
  const spineIds: string[] = [];
  const itemrefPattern = /<(?:[A-Za-z0-9_-]+:)?itemref\b([^>]*)\/?>/gi;
  for (const match of opfXml.matchAll(itemrefPattern)) {
    const idref = readAttribute(match[0], 'idref');
    if (idref.length > 0) {
      spineIds.push(idref);
    }
  }

  const chapters: ParsedEpubChapter[] = [];
  for (const idref of spineIds) {
    if (chapters.length >= MAX_REFERENCE_CHAPTERS_PER_IMPORT) {
      break;
    }
    const href = manifest.get(idref);
    if (!href) {
      continue;
    }
    const entryPath = resolveArchivePath(opfDir, href);
    if (entryPath === null) {
      continue;
    }
    const raw = readEntry(entryPath);
    if (!raw) {
      continue;
    }

    const html = raw.toString('utf8');
    const fallbackTitle = `第 ${chapters.length + 1} 章`;
    const chapterTitle = extractChapterTitle(html) || fallbackTitle;
    let contentText = extractChapterText(html);
    if (contentText.length === 0) {
      continue;
    }
    // 首个非空行与章节名完全一致时去重（避免正文首行重复标题）。
    const firstLine = contentText.split('\n')[0]?.trim() ?? '';
    if (firstLine.length > 0 && firstLine === chapterTitle) {
      contentText = contentText.slice(firstLine.length).trim();
    }
    if (contentText.length === 0) {
      continue;
    }

    chapters.push({
      title: chapterTitle,
      contentText,
      wordCount: countNovelWords(contentText),
    });
  }

  if (chapters.length === 0) {
    throw invalidEpub('EPUB 中没有解析到任何有效正文章节，请检查文件是否完整。');
  }

  return { title: bookTitle, author: bookAuthor, chapters };
}
