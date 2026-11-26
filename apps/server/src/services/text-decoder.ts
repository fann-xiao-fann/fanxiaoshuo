import {
  API_ERROR_CODES,
  MAX_REFERENCE_TEXT_BYTES,
  type ReferenceImportEncoding,
} from '@fanxiaoshuo/shared';
import { ApiError } from '../errors.js';

/**
 * 参考书导入文本解码服务（零外部依赖，仅使用 Node 22 内置 `TextDecoder`）。
 *
 * 支持三种编码：
 * - `utf-8`：严格解码并自动剥离 UTF-8 BOM；
 * - `gb18030`：使用 Node 内置 `TextDecoder('gb18030')`（覆盖 GBK / GB2312 常见网文素材）；
 * - `auto`：先以 `fatal: true` 严格尝试 UTF-8，抛 `TypeError` 时自动回退 GB18030。
 *
 * 安全上限：解码后的原始字节数不得超过 `MAX_REFERENCE_TEXT_BYTES`（4 MB）。
 * 非法 Base64、空载荷与空文本一律抛出 `ApiError(REFERENCE_IMPORT_INVALID)`，
 * 由统一错误处理器映射为 `400`。
 */

/** Base64 字符集（允许换行 / 空格等空白字符，与共享契约保持一致）。 */
const BASE64_BODY_PATTERN = /^[A-Za-z0-9+/]*={0,2}$/;

function invalidImport(message: string, cause?: unknown): ApiError {
  return new ApiError(
    API_ERROR_CODES.REFERENCE_IMPORT_INVALID,
    message,
    cause === undefined ? {} : { cause },
  );
}

/**
 * 把 Base64 载荷解码为原始字节（导入文本与 EPUB 共用）。
 *
 * @throws {ApiError} 非法 Base64 / 空载荷 / 超过 4 MB 上限
 */
export function decodeBase64Bytes(base64: string): Buffer {
  const compact = base64.replace(/\s+/g, '');
  if (compact.length === 0 || !BASE64_BODY_PATTERN.test(compact) || compact.length % 4 === 1) {
    throw invalidImport('导入内容不是合法的 Base64 编码，请检查文件或粘贴内容后重试。');
  }

  // 兼容未补齐 `=` 的 Base64 载荷（浏览器 FileReader 通常已补齐）。
  const padded = compact + '='.repeat((4 - (compact.length % 4)) % 4);
  const bytes = Buffer.from(padded, 'base64');

  if (bytes.length === 0) {
    throw invalidImport('导入内容为空，请上传非空文件或粘贴正文后重试。');
  }
  if (bytes.length > MAX_REFERENCE_TEXT_BYTES) {
    throw invalidImport(
      `导入内容超过 ${Math.round(MAX_REFERENCE_TEXT_BYTES / 1024 / 1024)} MB 上限，请拆分后分批导入。`,
    );
  }
  return bytes;
}

/** 剥离 UTF-8 BOM（只在文本首字符为 `U+FEFF` 时移除）。 */
function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfe_ff ? text.slice(1) : text;
}

/** 严格 UTF-8 解码（失败由调用方决定回退策略）。 */
function decodeUtf8Strict(bytes: Buffer): string {
  return stripBom(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
}

/** GB18030 解码（Node 完整 ICU 内置编码，无需第三方依赖）。 */
function decodeGb18030(bytes: Buffer): string {
  try {
    return new TextDecoder('gb18030').decode(bytes);
  } catch (error) {
    throw invalidImport(
      '当前运行环境不支持 GB18030 解码，请将文件另存为 UTF-8 编码后重新导入。',
      error,
    );
  }
}

/**
 * 解码上传的文本文件（TXT / Markdown）。
 *
 * @throws {ApiError} 非法 Base64 / 超过 4 MB / 编码不兼容 / 空内容
 */
export function decodeUploadedText(base64: string, encoding: ReferenceImportEncoding): string {
  const bytes = decodeBase64Bytes(base64);

  let text: string;
  if (encoding === 'utf-8') {
    try {
      text = decodeUtf8Strict(bytes);
    } catch (error) {
      throw invalidImport('文件不是合法的 UTF-8 编码，请改用「自动识别」或 GB18030 重试。', error);
    }
  } else if (encoding === 'gb18030') {
    text = decodeGb18030(bytes);
  } else {
    try {
      text = decodeUtf8Strict(bytes);
    } catch {
      // 严格 UTF-8 失败 → 自动回退 GB18030（中文网文 TXT 最常见编码）。
      text = decodeGb18030(bytes);
    }
  }

  if (text.trim().length === 0) {
    throw invalidImport('导入内容为空，请上传非空文件或粘贴正文后重试。');
  }
  return text;
}
