import { API_ERROR_CODES } from '@fanxiaoshuo/shared';
import { describe, expect, it } from 'vitest';
import { ApiError } from '../errors.js';
import { parseEpubBuffer } from '../services/epub-parser.js';
import { decodeUploadedText } from '../services/text-decoder.js';
import { buildZip, createEpubBuffer } from './helpers/epub-fixtures.js';

/* -------------------------------------------------------------------------- */
/*                                 测试工具                                   */
/* -------------------------------------------------------------------------- */

/** 断言抛出指定错误码的 `ApiError`。 */
function expectApiError(run: () => unknown, code: string): void {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe(code);
    return;
  }
  throw new Error(`预期抛出 ${code}，但未抛出任何异常`);
}

/** GB18030 编码的样章文本（`第一章 风起 / 第二章 雨落`）。 */
const GB18030_SAMPLE_HEX =
  'b5dad2bbd5c220b7e7c6f00ac9d9c4eab8babda3b3f6b3a4b0b2a1a30ab5dab6fed5c220d3eac2e40ab3a4b0b2b3c7cde2d3eac9f9bcb1a1a3';

const GB18030_SAMPLE_TEXT =
  '第一章 风起\n少年负剑出长安。\n第二章 雨落\n长安城外雨声急。';

const EPUB_OPTIONS = {
  title: '剑起长安',
  author: '风起客',
  chapters: [
    {
      title: '第一章 风起',
      paragraphs: ['少年负剑出长安，心向远方。', '城外风急 & 雨骤。'],
    },
    {
      title: '第二章 雨落',
      paragraphs: ['长安城外雨声急，他握紧了剑柄。'],
    },
  ],
} as const;

/* -------------------------------------------------------------------------- */
/*                                EPUB 解析                                   */
/* -------------------------------------------------------------------------- */

describe('EPUB 解析器（零外部依赖 ZIP / OPF / XHTML）', () => {
  it('解析 Store（method 0）压缩的标准 EPUB，提取书目元信息与有序章节', () => {
    const parsed = parseEpubBuffer(createEpubBuffer({ ...EPUB_OPTIONS, compress: false }));

    expect(parsed.title).toBe('剑起长安');
    expect(parsed.author).toBe('风起客');
    expect(parsed.chapters).toHaveLength(2);
    expect(parsed.chapters.map((chapter) => chapter.title)).toEqual([
      '第一章 风起',
      '第二章 雨落',
    ]);
    expect(parsed.chapters[0]?.contentText).toContain('少年负剑出长安');
    expect(parsed.chapters[0]?.contentText).toContain('城外风急 & 雨骤。');
    // 正文已剥离 HTML 标签与 `<h1>` 标题行，不残留尖括号。
    expect(parsed.chapters[0]?.contentText).not.toContain('<');
    expect(parsed.chapters[0]?.wordCount).toBeGreaterThan(0);
  });

  it('解析 Deflate（method 8）压缩的 EPUB，并正确解码 HTML 实体', () => {
    const parsed = parseEpubBuffer(createEpubBuffer({ ...EPUB_OPTIONS, compress: true }));

    expect(parsed.title).toBe('剑起长安');
    expect(parsed.chapters).toHaveLength(2);
    const combined = parsed.chapters.map((chapter) => chapter.contentText).join('\n');
    expect(combined).toContain('心向远方');
    expect(combined).toContain('&');
    expect(parsed.chapters[1]?.contentText).toContain('他握紧了剑柄');
  });

  it('拒绝损坏的压缩包与非 EPUB 字节流', () => {
    expectApiError(
      () => parseEpubBuffer(Buffer.from('这根本不是 ZIP 文件，只是普通文本。', 'utf8')),
      API_ERROR_CODES.REFERENCE_IMPORT_INVALID,
    );
    expectApiError(
      () => parseEpubBuffer(Buffer.alloc(0)),
      API_ERROR_CODES.REFERENCE_IMPORT_INVALID,
    );
  });

  it('缺少 META-INF/container.xml 或没有有效正文时拒绝导入', () => {
    const noContainer = buildZip([
      { name: 'mimetype', data: 'application/epub+zip' },
      { name: 'OEBPS/content.opf', data: '<package></package>' },
    ]);
    expectApiError(
      () => parseEpubBuffer(noContainer),
      API_ERROR_CODES.REFERENCE_IMPORT_INVALID,
    );

    const emptyBook = createEpubBuffer({ ...EPUB_OPTIONS, compress: false, chapters: [] });
    expectApiError(
      () => parseEpubBuffer(emptyBook),
      API_ERROR_CODES.REFERENCE_IMPORT_INVALID,
    );
  });

  it('拒绝路径遍历条目（Clean-room 安全边界）', () => {
    const malicious = buildZip([
      { name: '../evil.xhtml', data: '<html><body>evil</body></html>' },
      { name: 'mimetype', data: 'application/epub+zip' },
    ]);
    expectApiError(
      () => parseEpubBuffer(malicious),
      API_ERROR_CODES.REFERENCE_IMPORT_INVALID,
    );
  });
});

/* -------------------------------------------------------------------------- */
/*                              编码自动识别                                   */
/* -------------------------------------------------------------------------- */

describe('文本解码服务（UTF-8 / GB18030 / 自动识别）', () => {
  it('UTF-8 解码自动剥离 BOM', () => {
    const bytes = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from('第一章 风起\n少年负剑出长安。', 'utf8'),
    ]);
    const text = decodeUploadedText(bytes.toString('base64'), 'utf-8');
    expect(text.startsWith('第一章')).toBe(true);
    expect(text).not.toContain('\uFEFF');
  });

  it('auto 编码在严格 UTF-8 失败后自动回退 GB18030', () => {
    const base64 = Buffer.from(GB18030_SAMPLE_HEX, 'hex').toString('base64');
    const text = decodeUploadedText(base64, 'auto');
    expect(text).toContain('第一章 风起');
    expect(text).toContain('长安城外雨声急');
    expect(text).toBe(GB18030_SAMPLE_TEXT);
  });

  it('显式 GB18030 解码与 auto 结果一致', () => {
    const base64 = Buffer.from(GB18030_SAMPLE_HEX, 'hex').toString('base64');
    expect(decodeUploadedText(base64, 'gb18030')).toBe(GB18030_SAMPLE_TEXT);
  });

  it('显式 UTF-8 遇到 GB18030 字节时拒绝导入', () => {
    const base64 = Buffer.from(GB18030_SAMPLE_HEX, 'hex').toString('base64');
    expectApiError(
      () => decodeUploadedText(base64, 'utf-8'),
      API_ERROR_CODES.REFERENCE_IMPORT_INVALID,
    );
  });

  it('非法 Base64 / 空内容统一返回 REFERENCE_IMPORT_INVALID', () => {
    expectApiError(
      () => decodeUploadedText('***not-base64***', 'auto'),
      API_ERROR_CODES.REFERENCE_IMPORT_INVALID,
    );
    expectApiError(() => decodeUploadedText('', 'auto'), API_ERROR_CODES.REFERENCE_IMPORT_INVALID);
    expectApiError(
      () => decodeUploadedText('   ', 'auto'),
      API_ERROR_CODES.REFERENCE_IMPORT_INVALID,
    );
    // 合法 Base64 但解码后为空白文本
    expectApiError(
      () => decodeUploadedText(Buffer.from('   \n  ', 'utf8').toString('base64'), 'auto'),
      API_ERROR_CODES.REFERENCE_IMPORT_INVALID,
    );
  });

  it('超过 4 MB 上限的导入内容被拒绝', () => {
    const oversized = Buffer.alloc(4 * 1024 * 1024 + 16, 0x61);
    expectApiError(
      () => decodeUploadedText(oversized.toString('base64'), 'auto'),
      API_ERROR_CODES.REFERENCE_IMPORT_INVALID,
    );
  });
});
