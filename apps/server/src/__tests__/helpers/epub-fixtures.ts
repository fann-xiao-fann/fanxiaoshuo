import { deflateRawSync } from 'node:zlib';

/**
 * 测试专用 ZIP / EPUB 构造器（零第三方依赖）。
 *
 * 用代码动态生成真实 ZIP 字节流（正确的本地文件头 / 中央目录 / EOCD / CRC32），
 * 供 `epub-parser.test.ts` 与 `library.test.ts` 验证 Store 与 Deflate 两种压缩方式。
 */

export interface ZipFixtureFile {
  readonly name: string;
  readonly data: Buffer | string;
  /** `true` 使用 Deflate（method 8）；默认 Store（method 0） */
  readonly compress?: boolean;
}

/** CRC32 查表（多项式 0xEDB88320）。 */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xed_b8_83_20 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();

function crc32(data: Buffer): number {
  let crc = 0xff_ff_ff_ff;
  for (const byte of data) {
    crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  }
  return (crc ^ 0xff_ff_ff_ff) >>> 0;
}

/** 构造标准 ZIP 字节流（UTF-8 文件名，无 ZIP64）。 */
export function buildZip(files: readonly ZipFixtureFile[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBytes = Buffer.from(file.name, 'utf8');
    const raw = Buffer.isBuffer(file.data) ? file.data : Buffer.from(file.data, 'utf8');
    const method = file.compress === true ? 8 : 0;
    const payload = method === 8 ? deflateRawSync(raw) : raw;
    const checksum = crc32(raw);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04_03_4b_50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x08_00, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02_01_4b_50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x08_00, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(payload.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);

    localParts.push(local, nameBytes, payload);
    centralParts.push(central, nameBytes);
    offset += local.length + nameBytes.length + payload.length;
  }

  const centralDirectory = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06_05_4b_50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralDirectory.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDirectory, eocd]);
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export interface EpubFixtureOptions {
  readonly title: string;
  readonly author: string;
  /** `true` 时全部正文文件使用 Deflate，`false` 时全部 Store */
  readonly compress: boolean;
  readonly chapters: readonly { readonly title: string; readonly paragraphs: readonly string[] }[];
}

/** 构造一个结构完整的最小标准 EPUB 压缩包。 */
export function createEpubBuffer(options: EpubFixtureOptions): Buffer {
  const container = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

  const manifestItems = options.chapters
    .map(
      (_chapter, index) =>
        `    <item id="chapter${index + 1}" href="text/chapter${index + 1}.xhtml" media-type="application/xhtml+xml"/>`,
    )
    .join('\n');
  const spineItems = options.chapters
    .map((_chapter, index) => `    <itemref idref="chapter${index + 1}"/>`)
    .join('\n');

  const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="book-id">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="book-id">urn:uuid:test-epub</dc:identifier>
    <dc:title>${escapeXml(options.title)}</dc:title>
    <dc:creator>${escapeXml(options.author)}</dc:creator>
    <dc:language>zh-CN</dc:language>
  </metadata>
  <manifest>
${manifestItems}
  </manifest>
  <spine>
${spineItems}
  </spine>
</package>`;

  const chapterFiles = options.chapters.map((chapter, index) => {
    const body = chapter.paragraphs
      .map((paragraph) => `    <p>${escapeXml(paragraph)}</p>`)
      .join('\n');
    const xhtml = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="zh-CN">
  <head><title>${escapeXml(chapter.title)}</title></head>
  <body>
    <h1>${escapeXml(chapter.title)}</h1>
${body}
  </body>
</html>`;
    return {
      name: `OEBPS/text/chapter${index + 1}.xhtml`,
      data: xhtml,
      compress: options.compress,
    } satisfies ZipFixtureFile;
  });

  return buildZip([
    { name: 'mimetype', data: 'application/epub+zip', compress: false },
    { name: 'META-INF/container.xml', data: container, compress: options.compress },
    { name: 'OEBPS/content.opf', data: opf, compress: options.compress },
    ...chapterFiles,
  ]);
}
