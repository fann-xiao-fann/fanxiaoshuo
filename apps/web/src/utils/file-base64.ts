import { MAX_REFERENCE_TEXT_BYTES } from '@fanxiaoshuo/shared';

/**
 * 本地素材读取工具（浏览器端）。
 *
 * 参考书库的 4 种导入通道都要求「用户自带素材」，因此需要把本地文件读成
 * Base64 交给服务端解码（UTF-8 / GB18030）或解析 EPUB。这里集中处理三件事：
 * 1. 文件大小前置校验（默认 4 MB，与共享常量 `MAX_REFERENCE_TEXT_BYTES` 对齐），
 *    超限直接给出友好中文提示，避免把 6 MB 的请求发出去再被 413 拒绝；
 * 2. 分块 Base64 编码，避免 `String.fromCharCode(...bytes)` 参数过多导致栈溢出；
 * 3. 扩展名判定，让导入弹窗能自动切到正确页签（TXT/MD、EPUB、CSV/JSON）。
 */

/** 参考书素材的友好体积上限文案。 */
export const REFERENCE_FILE_SIZE_LIMIT_LABEL = '4 MB';

/** 素材读取失败（超限 / 空文件 / 浏览器不支持），`message` 可直接展示给用户。 */
export class ReferenceFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReferenceFileError';
  }
}

/** 文件扩展名（小写、不含点）；无扩展名时返回空串。 */
export function referenceFileExtension(fileName: string): string {
  const index = fileName.lastIndexOf('.');
  if (index < 0 || index === fileName.length - 1) {
    return '';
  }
  return fileName.slice(index + 1).toLowerCase();
}

/** `.txt` / `.md` / `.markdown` 文本素材。 */
export function isReferenceTextFile(fileName: string): boolean {
  return ['txt', 'md', 'markdown', 'text'].includes(referenceFileExtension(fileName));
}

/** `.epub` 电子书。 */
export function isReferenceEpubFile(fileName: string): boolean {
  return referenceFileExtension(fileName) === 'epub';
}

/** `.csv` / `.json` 市场书单。 */
export function isReferenceCatalogFile(fileName: string): boolean {
  return ['csv', 'json'].includes(referenceFileExtension(fileName));
}

/** 人性化体积（1.2 MB / 340 KB）。 */
export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0 KB';
  }
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, '')} MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/**
 * 读取文件为原始字节的 Base64（不含 `data:` 前缀）。
 *
 * @throws ReferenceFileError 文件为空、超过上限或当前环境不支持读取。
 */
export async function readFileAsBase64(
  file: File,
  maxBytes: number = MAX_REFERENCE_TEXT_BYTES,
): Promise<string> {
  if (file.size === 0) {
    throw new ReferenceFileError('文件内容为空，请重新选择。');
  }
  if (file.size > maxBytes) {
    throw new ReferenceFileError(
      `文件体积 ${formatFileSize(file.size)} 超过 ${formatFileSize(maxBytes)} 上限，请精简后重新导入。`,
    );
  }
  if (typeof file.arrayBuffer !== 'function') {
    throw new ReferenceFileError('当前浏览器不支持读取本地文件，请改用粘贴文本导入。');
  }

  const buffer = await file.arrayBuffer();
  return bytesToBase64(new Uint8Array(buffer));
}

/**
 * 读取纯文本文件内容（书单格式探测用）。
 *
 * 参考书正文统一走 Base64（服务端负责 UTF-8 / GB18030 自动解码），
 * 但书单 CSV / JSON 需要前端先判断格式，因此这里用 UTF-8 读一次做探测；
 * 探测失败时退回 `${}`（调用方按 CSV 处理）。
 */
export async function readFileAsText(file: File): Promise<string> {
  if (typeof file.text === 'function') {
    return file.text();
  }
  const base64 = await readFileAsBase64(file);
  return atob(base64);
}

/** 分块 Base64 编码（每块 8 KB，规避参数数量上限）。 */
export function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x2000;
  let binary = '';
  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
  }
  return btoa(binary);
}

/** 去掉可能存在的 `data:*;base64,` 前缀，保证只提交纯 Base64。 */
export function stripBase64DataUrlPrefix(value: string): string {
  const marker = 'base64,';
  const index = value.indexOf(marker);
  if (value.startsWith('data:') && index > 0) {
    return value.slice(index + marker.length);
  }
  return value;
}
