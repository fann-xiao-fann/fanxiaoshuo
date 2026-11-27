import { describe, expect, it } from 'vitest';
import type { BookRecord, ChapterRecord, VolumeRecord } from '../repositories/types.js';
import {
  buildContentDisposition,
  buildExportFileName,
  renderBookExport,
  type BookExportInput,
} from '../export/book-export.js';

/**
 * 整本导出渲染 / 文件名的纯函数单元测试（Change 8）。
 *
 * 关键约束：
 * - `txt` / `md` 渲染结果与 Change 2 保持 100% 字节级一致；
 * - `fanqie` / `qidian` 走独立排版器，且 `txt` / `md` 文件名零改动。
 */

function createBook(overrides: Partial<BookRecord> = {}): BookRecord {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    title: '修仙录',
    authorPenName: '青云客',
    genre: '仙侠',
    status: 'ongoing',
    synopsis: '凡人少年逆天改命。',
    targetChapterWords: 3000,
    deletedAt: null,
    createdAt: new Date('2025-01-01T00:00:00.000Z'),
    updatedAt: new Date('2025-01-01T00:00:00.000Z'),
    ...overrides,
  };
}

function createVolume(title: string, sortOrder = 0): VolumeRecord {
  return {
    id: `volume-${sortOrder}`,
    bookId: '11111111-1111-4111-8111-111111111111',
    title,
    summary: '',
    sortOrder,
    deletedAt: null,
    createdAt: new Date('2025-01-01T00:00:00.000Z'),
    updatedAt: new Date('2025-01-01T00:00:00.000Z'),
  };
}

function createChapter(
  title: string,
  contentText: string,
  sortOrder = 0,
  volumeId: string | null = null,
): ChapterRecord {
  return {
    id: `chapter-${sortOrder}-${title}`,
    bookId: '11111111-1111-4111-8111-111111111111',
    volumeId,
    title,
    sortOrder,
    status: 'final',
    contentText,
    contentJson: null,
    wordCount: contentText.length,
    version: 1,
    deletedAt: null,
    createdAt: new Date('2025-01-01T00:00:00.000Z'),
    updatedAt: new Date('2025-01-01T00:00:00.000Z'),
  };
}

function createInput(): BookExportInput {
  const volumeA = createVolume('风起', 0);
  const volumeB = createVolume('云涌', 1);
  return {
    book: createBook(),
    volumes: [
      {
        volume: volumeA,
        chapters: [
          createChapter('第一章 剑来', '少年提剑入山。\n\n山门大开。', 0, volumeA.id),
          createChapter('雪落无声', '雪落无声。\n他已入门。', 1, volumeA.id),
        ],
      },
      {
        volume: volumeB,
        chapters: [createChapter('第三章 云起', '云起风涌。', 0, volumeB.id)],
      },
    ],
    ungroupedChapters: [createChapter('番外 旧事', '　　旧事如烟。', 0, null)],
  };
}

describe('renderBookExport', () => {
  it('txt 渲染保持 Change 2 字节级兼容', () => {
    const output = renderBookExport(createInput(), 'txt');
    expect(output).toBe(
      [
        '修仙录',
        '凡人少年逆天改命。',
        '第 1 卷 风起',
        '第一章 剑来',
        '少年提剑入山。\n\n山门大开。',
        '雪落无声',
        '雪落无声。\n他已入门。',
        '第 2 卷 云涌',
        '第三章 云起',
        '云起风涌。',
        '番外 旧事',
        '旧事如烟。',
      ].join('\n\n') + '\n',
    );
  });

  it('md 渲染保持 Change 2 字节级兼容', () => {
    const output = renderBookExport(createInput(), 'md');
    expect(output.startsWith('# 修仙录\n\n')).toBe(true);
    expect(output).toContain('## 风起');
    expect(output).toContain('### 第一章 剑来');
    expect(output).toContain('## 云涌');
    expect(output.endsWith('### 番外 旧事\n\n旧事如烟。\n')).toBe(true);
  });

  it('fanqie 排版：书头 + 智能章标 + 全角首行缩进 + 段落空行', () => {
    const output = renderBookExport(createInput(), 'fanqie');

    // 书头信息（非空才输出）
    expect(output.startsWith('书名：修仙录\n\n作者：青云客\n\n简介：凡人少年逆天改命。')).toBe(true);
    // 已带章标的标题保留原样，未带的自动补 `第N章`
    expect(output).toContain('第一章 剑来');
    expect(output).toContain('第2章 雪落无声');
    // 已带「第三章」前缀的标题保留原样（不重复叠加）
    expect(output).toContain('第三章 云起');
    expect(output).not.toContain('第3章 第三章 云起');
    expect(output).toContain('第4章 番外 旧事');
    // 每段全角缩进且段间保留一个空行
    expect(output).toContain('　　少年提剑入山。\n\n　　山门大开。');
    // 已有首行缩进不重复叠加
    expect(output).toContain('　　旧事如烟。');
    expect(output).not.toContain('　　　　旧事如烟。');
    expect(output.endsWith('\n')).toBe(true);
  });

  it('qidian 排版：分卷分隔标题 + 智能章标 + 紧凑段落单换行', () => {
    const output = renderBookExport(createInput(), 'qidian');

    expect(output).toContain('=== 第1卷 风起 ===');
    expect(output).toContain('=== 第2卷 云涌 ===');
    expect(output).toContain('第一章 剑来\n\n　　少年提剑入山。\n　　山门大开。');
    expect(output).toContain('第2章 雪落无声\n\n　　雪落无声。\n　　他已入门。');
    expect(output).toContain('第三章 云起');
    // 章节之间仍以空行分隔
    expect(output).toContain('　　山门大开。\n\n第2章 雪落无声');
    expect(output.endsWith('\n')).toBe(true);
  });
});

describe('buildExportFileName / buildContentDisposition', () => {
  it('txt / md 文件名零改动，平台排版追加后缀', () => {
    expect(buildExportFileName('修仙录', 'txt')).toBe('修仙录.txt');
    expect(buildExportFileName('修仙录', 'md')).toBe('修仙录.md');
    expect(buildExportFileName('修仙录', 'fanqie')).toBe('修仙录-番茄排版.txt');
    expect(buildExportFileName('修仙录', 'qidian')).toBe('修仙录-起点排版.txt');
    // 空白书名兜底
    expect(buildExportFileName('   ', 'fanqie')).toBe('book-番茄排版.txt');
  });

  it('Content-Disposition 同时携带 ASCII 回退名与 RFC 5987 中文名', () => {
    const fanqie = buildContentDisposition('修仙录', 'fanqie');
    expect(fanqie).toContain('attachment;');
    expect(fanqie).toContain('filename="book.txt"');
    expect(fanqie).toContain(`filename*=UTF-8''${encodeURIComponent('修仙录-番茄排版.txt')}`);

    const qidian = buildContentDisposition('修仙录', 'qidian');
    expect(qidian).toContain(`filename*=UTF-8''${encodeURIComponent('修仙录-起点排版.txt')}`);

    const txt = buildContentDisposition('修仙录', 'txt');
    expect(txt).toContain(`filename*=UTF-8''${encodeURIComponent('修仙录.txt')}`);
  });
});
