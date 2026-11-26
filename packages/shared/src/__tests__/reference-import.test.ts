import { describe, expect, it } from 'vitest';
import { MAX_REFERENCE_CATALOG_BATCH, MAX_REFERENCE_CHAPTERS_PER_IMPORT } from '../constants/library.js';
import {
  normalizeReferencePlatform,
  parseReferenceCatalogCsv,
  splitReferenceTextChapters,
} from '../utils/reference-import.js';
import { countNovelWords } from '../utils/word-count.js';

/* -------------------------------------------------------------------------- */
/*                              中文章节智能切分                                */
/* -------------------------------------------------------------------------- */

describe('splitReferenceTextChapters', () => {
  it('空文本返回空数组', () => {
    expect(splitReferenceTextChapters('')).toEqual([]);
    expect(splitReferenceTextChapters('   \n\n\u3000 ')).toEqual([]);
  });

  it('按中文「第X章」切分并归一化 CRLF', () => {
    const raw = '第一章 风起\r\n他推开门。\r\n\r\n第二章 云涌\r\n他抬头看天。\r\n';
    const chapters = splitReferenceTextChapters(raw);
    expect(chapters).toHaveLength(2);
    expect(chapters[0]?.title).toBe('第一章 风起');
    expect(chapters[0]?.contentText).toBe('他推开门。');
    expect(chapters[1]?.title).toBe('第二章 云涌');
    expect(chapters[1]?.contentText).toBe('他抬头看天。');
    expect(chapters[0]?.contentText.includes('\r')).toBe(false);
  });

  it('支持「第X回 / 节 / 卷 / 集 / 部」与中文数字', () => {
    const raw = [
      '第一回 初入江湖',
      '江湖很远。',
      '第十二节 暗流',
      '暗流涌动。',
      '第三卷 风起云涌',
      '风云再起。',
      '第四集 终局',
      '终局将至。',
      '第五部 归途',
      '归途漫漫。',
    ].join('\n');
    const chapters = splitReferenceTextChapters(raw);
    expect(chapters.map((chapter) => chapter.title)).toEqual([
      '第一回 初入江湖',
      '第十二节 暗流',
      '第三卷 风起云涌',
      '第四集 终局',
      '第五部 归途',
    ]);
  });

  it('支持 Markdown 标题与 Chapter N（剥离 # 标记）', () => {
    const raw = ['# 第一章 开场', '开场正文。', '## 第二章 转折', '转折正文。'].join('\n');
    const chapters = splitReferenceTextChapters(raw);
    expect(chapters.map((chapter) => chapter.title)).toEqual(['第一章 开场', '第二章 转折']);

    const english = splitReferenceTextChapters(
      ['Chapter 1 The Gate', 'The gate opened.', 'Chapter 2 The Storm', 'The storm came.'].join(
        '\n',
      ),
    );
    expect(english).toHaveLength(2);
    expect(english[1]?.title).toBe('Chapter 2 The Storm');
  });

  it('首个标题前的长内容自动归为「序章 / 引言」，短内容丢弃', () => {
    const longPreamble = '楔子内容'.repeat(20);
    const chapters = splitReferenceTextChapters(
      [longPreamble, '第一章 风起', '正文开始。'].join('\n'),
    );
    expect(chapters).toHaveLength(2);
    expect(chapters[0]?.title).toBe('序章 / 引言');
    expect(chapters[0]?.contentText).toBe(longPreamble);

    const shortPreamble = splitReferenceTextChapters(
      ['作者的话：求收藏', '第一章 风起', '正文开始。'].join('\n'),
    );
    expect(shortPreamble).toHaveLength(1);
    expect(shortPreamble[0]?.title).toBe('第一章 风起');
  });

  it('过滤纯空白章节', () => {
    const chapters = splitReferenceTextChapters(
      ['第一章 空章', '', '   ', '第二章 有内容', '这里才是正文。'].join('\n'),
    );
    expect(chapters).toHaveLength(1);
    expect(chapters[0]?.title).toBe('第二章 有内容');
  });

  it('无任何标题时整篇作为 1 章，并使用兜底标题', () => {
    const chapters = splitReferenceTextChapters('这是一段没有章节标题的样章正文。');
    expect(chapters).toHaveLength(1);
    expect(chapters[0]?.title).toBe('正文');
    expect(chapters[0]?.contentText).toBe('这是一段没有章节标题的样章正文。');

    const custom = splitReferenceTextChapters('另一段正文。', { fallbackTitle: '手工样章' });
    expect(custom[0]?.title).toBe('手工样章');
  });

  it('无标题且超过 15,000 字时按段落自动分片', () => {
    const paragraph = '字'.repeat(3_000);
    const raw = Array.from({ length: 10 }, () => paragraph).join('\n\n');
    const chapters = splitReferenceTextChapters(raw);
    expect(chapters.length).toBeGreaterThan(1);
    expect(chapters[0]?.title).toBe('正文（第 1 部分）');
    expect(chapters.every((chapter) => chapter.wordCount > 0)).toBe(true);
    const mergedWords = chapters.reduce((sum, chapter) => sum + chapter.wordCount, 0);
    expect(mergedWords).toBe(countNovelWords(raw));
  });

  it('章节数受 maxChapters 与全局上限约束', () => {
    const raw = Array.from({ length: 5 }, (_, index) => `第${index + 1}章 测试\n正文内容`).join('\n');
    expect(splitReferenceTextChapters(raw, { maxChapters: 2 })).toHaveLength(2);
    expect(splitReferenceTextChapters(raw)).toHaveLength(5);
    expect(splitReferenceTextChapters(raw, { maxChapters: 0 })).toHaveLength(5);
    expect(splitReferenceTextChapters(raw, { maxChapters: 10_000 }).length).toBeLessThanOrEqual(
      MAX_REFERENCE_CHAPTERS_PER_IMPORT,
    );
  });

  it('wordCount 与统一网文字数口径一致', () => {
    const chapters = splitReferenceTextChapters('第一章 风起\nHello 世界 12345');
    expect(chapters[0]?.wordCount).toBe(countNovelWords('Hello 世界 12345'));
    expect(chapters[0]?.wordCount).toBe(4);
  });
});

/* -------------------------------------------------------------------------- */
/*                                平台别名归一                                  */
/* -------------------------------------------------------------------------- */

describe('normalizeReferencePlatform', () => {
  it('识别中英文别名', () => {
    expect(normalizeReferencePlatform('番茄')).toBe('fanqie');
    expect(normalizeReferencePlatform('番茄小说')).toBe('fanqie');
    expect(normalizeReferencePlatform(' 起点 ')).toBe('qidian');
    expect(normalizeReferencePlatform('起点中文网')).toBe('qidian');
    expect(normalizeReferencePlatform('晋江文学城')).toBe('jjwxc');
    expect(normalizeReferencePlatform('纵横中文网')).toBe('zongheng');
    expect(normalizeReferencePlatform('FanQie')).toBe('fanqie');
    expect(normalizeReferencePlatform('JinJiang')).toBe('other');
    expect(normalizeReferencePlatform('jjwxc')).toBe('jjwxc');
  });

  it('无法识别或为空时回退 fallback', () => {
    expect(normalizeReferencePlatform('未知平台')).toBe('other');
    expect(normalizeReferencePlatform('')).toBe('other');
    expect(normalizeReferencePlatform('   ')).toBe('other');
    expect(normalizeReferencePlatform('未知平台', 'qidian')).toBe('qidian');
    expect(normalizeReferencePlatform('', 'zongheng')).toBe('zongheng');
  });
});

/* -------------------------------------------------------------------------- */
/*                              书单 CSV 解析                                  */
/* -------------------------------------------------------------------------- */

describe('parseReferenceCatalogCsv', () => {
  it('解析中英文表头并归一字段', () => {
    const csv = ['书名,作者,平台,题材,标签,简介,字数,评分,热度,状态,备注', '某书,某人,番茄小说,都市异能,爽文|单女主,一段简介,120万,8.6,收藏12万,连载中,重点跟踪'].join(
      '\n',
    );
    const result = parseReferenceCatalogCsv(csv);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.items).toHaveLength(1);
    const item = result.items[0];
    expect(item?.title).toBe('某书');
    expect(item?.author).toBe('某人');
    expect(item?.platform).toBe('fanqie');
    expect(item?.genre).toBe('都市异能');
    expect(item?.tags).toEqual(['爽文', '单女主']);
    expect(item?.synopsis).toBe('一段简介');
    expect(item?.wordCountHint).toBe(1_200_000);
    expect(item?.rating).toBe(8.6);
    expect(item?.heatScore).toBe('收藏12万');
    expect(item?.statusLabel).toBe('连载中');
    expect(item?.notes).toBe('重点跟踪');
  });

  it('支持英文表头与 BOM', () => {
    const csv = '\uFEFFtitle,author,platform,genre,word_count\nBook A,Writer B,起点,玄幻,"12,000"';
    const result = parseReferenceCatalogCsv(csv);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.items[0]?.platform).toBe('qidian');
    expect(result.items[0]?.wordCountHint).toBe(12_000);
  });

  it('RFC 4180：双引号内逗号 / 换行 / 转义双引号', () => {
    const csv = [
      '书名,作者,简介',
      '"某书, 特别版","某人","他说：""别走""，\n然后真的走了。"',
    ].join('\n');
    const result = parseReferenceCatalogCsv(csv);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.items).toHaveLength(1);
    expect(result.items[0]?.title).toBe('某书, 特别版');
    expect(result.items[0]?.author).toBe('某人');
    expect(result.items[0]?.synopsis).toBe('他说："别走"，\n然后真的走了。');
  });

  it('缺少平台列时应用 defaultPlatform，无法识别的平台同样回退', () => {
    const noPlatform = parseReferenceCatalogCsv('书名,作者\n某书,某人', 'jjwxc');
    expect(noPlatform.ok).toBe(true);
    if (noPlatform.ok) {
      expect(noPlatform.items[0]?.platform).toBe('jjwxc');
    }

    const unknownPlatform = parseReferenceCatalogCsv('书名,平台\n某书,火星小说', 'zongheng');
    expect(unknownPlatform.ok).toBe(true);
    if (unknownPlatform.ok) {
      expect(unknownPlatform.items[0]?.platform).toBe('zongheng');
    }
  });

  it('非法评分与非法字数被忽略而不污染条目', () => {
    const csv = ['书名,评分,字数', '某书,十二分,很多字'].join('\n');
    const result = parseReferenceCatalogCsv(csv);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.items[0]?.rating).toBeUndefined();
    expect(result.items[0]?.wordCountHint).toBeUndefined();
  });

  it('跳过书名为空的行，全部为空时返回错误', () => {
    const mixed = parseReferenceCatalogCsv(['书名,作者', ',某人', '有效书,某人'].join('\n'));
    expect(mixed.ok).toBe(true);
    if (mixed.ok) {
      expect(mixed.items).toHaveLength(1);
      expect(mixed.items[0]?.title).toBe('有效书');
    }

    const blank = parseReferenceCatalogCsv(['书名,作者', ',某人'].join('\n'));
    expect(blank.ok).toBe(false);
    if (!blank.ok) {
      expect(blank.error).toContain('有效条目');
    }
  });

  it('空表 / 只有表头 / 缺书名列 / 超 100 行均返回中文错误', () => {
    const empty = parseReferenceCatalogCsv('');
    expect(empty.ok).toBe(false);
    if (!empty.ok) {
      expect(empty.error).toContain('内容为空');
    }

    const headerOnly = parseReferenceCatalogCsv('书名,作者');
    expect(headerOnly.ok).toBe(false);
    if (!headerOnly.ok) {
      expect(headerOnly.error).toContain('没有可导入的数据');
    }

    const missingTitle = parseReferenceCatalogCsv('作者,平台\n某人,番茄');
    expect(missingTitle.ok).toBe(false);
    if (!missingTitle.ok) {
      expect(missingTitle.error).toContain('书名 / title');
    }

    const rows = Array.from({ length: MAX_REFERENCE_CATALOG_BATCH + 2 }, (_, index) => `书${index}`);
    const tooMany = parseReferenceCatalogCsv(['书名', ...rows].join('\n'));
    expect(tooMany.ok).toBe(false);
    if (!tooMany.ok) {
      expect(tooMany.error).toContain(`${MAX_REFERENCE_CATALOG_BATCH}`);
      expect(tooMany.error).toContain('拆分');
    }
  });

  it('恰好 100 行可以成功导入', () => {
    const rows = Array.from({ length: MAX_REFERENCE_CATALOG_BATCH }, (_, index) => `书${index}`);
    const result = parseReferenceCatalogCsv(['书名,平台', ...rows.map((title) => `${title},起点`)].join('\n'));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.items).toHaveLength(MAX_REFERENCE_CATALOG_BATCH);
      expect(result.items[0]?.platform).toBe('qidian');
    }
  });
});
