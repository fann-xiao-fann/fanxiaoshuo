import { describe, expect, it } from 'vitest';
import {
  DEFAULT_REFERENCE_DECONSTRUCT_CHAPTERS,
  MAX_REFERENCE_CATALOG_BATCH,
  MAX_REFERENCE_CHAPTERS_PER_IMPORT,
  MAX_REFERENCE_DECONSTRUCT_CHAPTERS,
  MAX_REFERENCE_TEXT_BYTES,
  REFERENCE_IMPORT_ENCODINGS,
  REFERENCE_IMPORT_ENCODING_LABELS,
  REFERENCE_PLATFORMS,
  REFERENCE_PLATFORM_ALIASES,
  REFERENCE_PLATFORM_LABELS,
  REFERENCE_SOURCE_TYPES,
  REFERENCE_SOURCE_TYPE_LABELS,
  resolveReferencePlatformLabel,
  resolveReferenceSourceTypeLabel,
} from '../constants/library.js';
import { MAX_CHAPTER_CONTENT_LENGTH } from '../constants/books.js';
import { PAGINATION } from '../constants/runtime.js';
import {
  REFERENCE_DECONSTRUCT_DEFAULT_CHAPTERS,
  REFERENCE_PROMPT_DIRECTIVE_MAX_LENGTH,
  bookReferenceBindingResponseSchema,
  createReferenceBookSchema,
  deconstructReferenceBookSchema,
  importReferenceCatalogResponseSchema,
  importReferenceCatalogSchema,
  importReferenceEpubSchema,
  importReferenceTextSchema,
  referenceBlueprintDataSchema,
  referenceBlueprintDtoSchema,
  referenceBlueprintListQuerySchema,
  referenceBlueprintListResponseSchema,
  referenceBookDetailSchema,
  referenceBookListQuerySchema,
  referenceBookListResponseSchema,
  referenceBookMetricsSchema,
  referenceBookSummarySchema,
  referenceCatalogFormatSchema,
  referenceChapterDetailSchema,
  referenceChapterSummarySchema,
  referenceImportEncodingSchema,
  referencePlatformSchema,
  referenceSourceTypeSchema,
  updateBookReferenceBindingSchema,
  updateReferenceBlueprintSchema,
  type ReferenceBlueprintData,
} from '../schemas/library.js';

/* -------------------------------------------------------------------------- */
/*                                  测试夹具                                   */
/* -------------------------------------------------------------------------- */

const BOOK_ID = '0f2a1b3c-4d5e-4f60-8a91-b2c3d4e5f601';
const CHAPTER_ID = '1a2b3c4d-5e6f-4a70-8b92-c3d4e5f60712';
const BLUEPRINT_ID = '2b3c4d5e-6f70-4a81-9ca3-d4e5f6071823';
const NOW = '2026-05-01T10:00:00.000Z';

const BLUEPRINT_DATA: ReferenceBlueprintData = {
  goldenThreeChapters: {
    openingHook: '开篇以倒计时式危机把主角推到悬崖边',
    chapter1Goal: '交代生存困境并抛出神秘信物',
    chapter2Goal: '首次反转，盟友露出真实立场',
    chapter3Goal: '完成首个能力闭环，留下更强的追读钩子',
    pacingCurve: '张力递进：压抑 → 试探 → 爆发 → 短暂喘息',
  },
  styleDna: {
    pov: '第三人称限知，紧贴主角感官',
    sentenceRhythm: '短句为主，动作段落节奏密集',
    dialogueRatio: '对话约 40%，以短句交锋推进冲突',
    emotionalTone: '冷峻底色，偶尔插入一点自嘲式幽默',
    signatureTechniques: ['以物件特写外化情绪', '章内双线并置'],
    forbiddenCliches: ['我就是我，是颜色不一样的烟火', '十五度仰角望向天空'],
  },
  conflictPattern: {
    coreLoop: '被轻视 → 隐忍蓄力 → 抓住信息差反打 → 引出更高一层对手',
    hookDensity: '每章至少 2 个悬念钩子，章末必留 1 个',
    payoffStyle: '小爽点每 2 章一次，大兑现集中在卷末',
    cliffhangerFormula: '目标即将达成时强行插入第三方变量',
  },
  characterArchetypes: [
    {
      roleType: '被低估的开局者',
      traits: '谨慎、擅长观察细节、失败后复盘极快',
      dynamicWithProtagonist: '同源竞争关系，互相映照出主角的成长代价',
    },
  ],
  promptDirective:
    '保持冷峻短句节奏，章内至少两次信息差反转；只借鉴节奏规律，不得复刻任何原著桥段。',
};

const BOOK_SUMMARY = {
  id: BOOK_ID,
  title: '参考书样章合集',
  author: '某位作者',
  platform: 'fanqie' as const,
  genre: '都市异能',
  tags: ['爽文', '单女主'],
  synopsis: '一段用于测试的简介。',
  sourceType: 'text_import' as const,
  metrics: { wordCountHint: 1_200_000, rating: 8.6, heatScore: '收藏 12 万' },
  chapterCount: 3,
  totalWordCount: 12_345,
  hasBlueprint: true,
  createdAt: NOW,
  updatedAt: NOW,
};

const BLUEPRINT_DTO = {
  id: BLUEPRINT_ID,
  referenceBookId: BOOK_ID,
  title: '参考书样章合集 · 拆书蓝图',
  platformFlavor: 'fanqie' as const,
  genre: '都市异能',
  summary: '黄金三章节奏偏快，冲突循环依赖信息差。',
  blueprint: BLUEPRINT_DATA,
  analyzedChapters: 3,
  modelRef: 'mock-gateway/mock-writer-1',
  inputTokens: 12_000,
  outputTokens: 1_800,
  estimatedCostUsd: 0.0123,
  createdAt: NOW,
  updatedAt: NOW,
};

/* -------------------------------------------------------------------------- */
/*                                  领域常量                                   */
/* -------------------------------------------------------------------------- */

describe('参考书库领域枚举', () => {
  it('平台风味 5 项且中文展示名全覆盖', () => {
    expect(REFERENCE_PLATFORMS).toEqual(['fanqie', 'qidian', 'jjwxc', 'zongheng', 'other']);
    expect(Object.keys(REFERENCE_PLATFORM_LABELS)).toHaveLength(REFERENCE_PLATFORMS.length);
    expect(REFERENCE_PLATFORM_LABELS.fanqie).toBe('番茄风味');
    expect(REFERENCE_PLATFORM_LABELS.qidian).toBe('起点风味');
    expect(REFERENCE_PLATFORM_LABELS.jjwxc).toBe('晋江风味');
    expect(REFERENCE_PLATFORM_LABELS.zongheng).toBe('纵横风味');
    expect(REFERENCE_PLATFORM_LABELS.other).toBe('通用/其他');
  });

  it('平台别名表的值全部落在枚举内', () => {
    for (const value of Object.values(REFERENCE_PLATFORM_ALIASES)) {
      expect(REFERENCE_PLATFORMS).toContain(value);
    }
    expect(REFERENCE_PLATFORM_ALIASES['番茄小说']).toBe('fanqie');
    expect(REFERENCE_PLATFORM_ALIASES['起点中文网']).toBe('qidian');
  });

  it('来源类型 4 项且中文展示名全覆盖', () => {
    expect(REFERENCE_SOURCE_TYPES).toEqual([
      'text_import',
      'epub_import',
      'catalog_csv',
      'manual_paste',
    ]);
    expect(Object.keys(REFERENCE_SOURCE_TYPE_LABELS)).toHaveLength(REFERENCE_SOURCE_TYPES.length);
    expect(REFERENCE_SOURCE_TYPE_LABELS.epub_import).toBe('EPUB 导入');
  });

  it('编码选项 3 项且中文展示名全覆盖', () => {
    expect(REFERENCE_IMPORT_ENCODINGS).toEqual(['auto', 'utf-8', 'gb18030']);
    expect(Object.keys(REFERENCE_IMPORT_ENCODING_LABELS)).toHaveLength(
      REFERENCE_IMPORT_ENCODINGS.length,
    );
    expect(REFERENCE_IMPORT_ENCODING_LABELS.auto).toBe('自动识别');
  });

  it('安全上限常量与设计文档一致', () => {
    expect(MAX_REFERENCE_CHAPTERS_PER_IMPORT).toBe(200);
    expect(MAX_REFERENCE_CATALOG_BATCH).toBe(100);
    expect(MAX_REFERENCE_DECONSTRUCT_CHAPTERS).toBe(5);
    expect(DEFAULT_REFERENCE_DECONSTRUCT_CHAPTERS).toBe(3);
    expect(MAX_REFERENCE_TEXT_BYTES).toBe(4 * 1024 * 1024);
    expect(REFERENCE_DECONSTRUCT_DEFAULT_CHAPTERS).toBe(DEFAULT_REFERENCE_DECONSTRUCT_CHAPTERS);
  });

  it('展示名兜底函数对未知值原样返回', () => {
    expect(resolveReferencePlatformLabel('fanqie')).toBe('番茄风味');
    expect(resolveReferencePlatformLabel('unknown')).toBe('unknown');
    expect(resolveReferenceSourceTypeLabel('catalog_csv')).toBe('书单导入');
    expect(resolveReferenceSourceTypeLabel('unknown')).toBe('unknown');
  });
});

/* -------------------------------------------------------------------------- */
/*                                  枚举 Schema                                */
/* -------------------------------------------------------------------------- */

describe('参考书库枚举 Schema', () => {
  it('接受全部合法枚举值并拒绝未知值', () => {
    for (const platform of REFERENCE_PLATFORMS) {
      expect(referencePlatformSchema.safeParse(platform).success).toBe(true);
    }
    expect(referencePlatformSchema.safeParse('tomato').success).toBe(false);

    for (const sourceType of REFERENCE_SOURCE_TYPES) {
      expect(referenceSourceTypeSchema.safeParse(sourceType).success).toBe(true);
    }
    expect(referenceSourceTypeSchema.safeParse('crawler').success).toBe(false);

    for (const encoding of REFERENCE_IMPORT_ENCODINGS) {
      expect(referenceImportEncodingSchema.safeParse(encoding).success).toBe(true);
    }
    expect(referenceImportEncodingSchema.safeParse('gbk').success).toBe(false);

    expect(referenceCatalogFormatSchema.safeParse('csv').success).toBe(true);
    expect(referenceCatalogFormatSchema.safeParse('xml').success).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/*                                  样章 DTO                                   */
/* -------------------------------------------------------------------------- */

describe('参考书样章 DTO', () => {
  it('目录项不含正文，且拒绝未知字段', () => {
    const summary = {
      id: CHAPTER_ID,
      referenceBookId: BOOK_ID,
      chapterIndex: 0,
      title: '第一章 风起',
      wordCount: 2_400,
      createdAt: NOW,
    };
    expect(referenceChapterSummarySchema.safeParse(summary).success).toBe(true);
    expect(
      referenceChapterSummarySchema.safeParse({ ...summary, contentText: '正文' }).success,
    ).toBe(false);
    expect(referenceChapterSummarySchema.safeParse({ ...summary, chapterIndex: -1 }).success).toBe(
      false,
    );
    expect(referenceChapterSummarySchema.safeParse({ ...summary, title: '' }).success).toBe(false);
  });

  it('详情在目录项基础上携带正文', () => {
    const detail = {
      id: CHAPTER_ID,
      referenceBookId: BOOK_ID,
      chapterIndex: 1,
      title: '第二章 破局',
      wordCount: 2_500,
      createdAt: NOW,
      contentText: '正文内容……',
    };
    expect(referenceChapterDetailSchema.safeParse(detail).success).toBe(true);
    expect(
      referenceChapterDetailSchema.safeParse({
        ...detail,
        contentText: 'x'.repeat(MAX_CHAPTER_CONTENT_LENGTH + 1),
      }).success,
    ).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/*                                 市场指标                                    */
/* -------------------------------------------------------------------------- */

describe('referenceBookMetricsSchema', () => {
  it('接受空对象与完整指标', () => {
    expect(referenceBookMetricsSchema.parse({})).toEqual({});
    const parsed = referenceBookMetricsSchema.parse({
      wordCountHint: 1_200_000,
      rating: 9.1,
      heatScore: '收藏 30 万',
      statusLabel: '连载中',
      notes: '读者留存高',
    });
    expect(parsed.rating).toBe(9.1);
  });

  it('允许数值型指标为 null 并拒绝越界评分 / 负数字数', () => {
    expect(referenceBookMetricsSchema.parse({ wordCountHint: null, rating: null })).toEqual({
      wordCountHint: null,
      rating: null,
    });
    expect(referenceBookMetricsSchema.safeParse({ rating: 11 }).success).toBe(false);
    expect(referenceBookMetricsSchema.safeParse({ wordCountHint: -1 }).success).toBe(false);
    expect(referenceBookMetricsSchema.safeParse({ wordCountHint: '120万' }).success).toBe(false);
  });

  it('拒绝未知指标字段（strictObject）', () => {
    expect(referenceBookMetricsSchema.safeParse({ unknownMetric: 1 }).success).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/*                                 参考书 DTO                                  */
/* -------------------------------------------------------------------------- */

describe('参考书 DTO', () => {
  it('摘要 DTO 接受合法载荷并拒绝未知字段', () => {
    const parsed = referenceBookSummarySchema.parse(BOOK_SUMMARY);
    expect(parsed.tags).toEqual(['爽文', '单女主']);
    expect(referenceBookSummarySchema.safeParse({ ...BOOK_SUMMARY, unexpected: true }).success).toBe(
      false,
    );
    expect(
      referenceBookSummarySchema.safeParse({ ...BOOK_SUMMARY, platform: 'tomato' }).success,
    ).toBe(false);
    expect(
      referenceBookSummarySchema.safeParse({ ...BOOK_SUMMARY, hasBlueprint: 'true' }).success,
    ).toBe(false);
  });

  it('详情 DTO 内嵌样章目录与蓝图列表（均不含正文）', () => {
    const detail = referenceBookDetailSchema.parse({
      ...BOOK_SUMMARY,
      chapters: [
        {
          id: CHAPTER_ID,
          referenceBookId: BOOK_ID,
          chapterIndex: 0,
          title: '第一章 风起',
          wordCount: 2_400,
          createdAt: NOW,
        },
      ],
      blueprints: [BLUEPRINT_DTO],
    });
    expect(detail.chapters).toHaveLength(1);
    expect(detail.blueprints[0]?.blueprint.styleDna.pov).toContain('第三人称');
  });
});

/* -------------------------------------------------------------------------- */
/*                                 拆书蓝图                                    */
/* -------------------------------------------------------------------------- */

describe('拆书蓝图契约', () => {
  it('核心数据结构解析通过且黄金三章 / 风格 DNA / 冲突循环齐备', () => {
    const parsed = referenceBlueprintDataSchema.parse(BLUEPRINT_DATA);
    expect(parsed.goldenThreeChapters.chapter3Goal).toContain('追读钩子');
    expect(parsed.styleDna.signatureTechniques).toHaveLength(2);
    expect(parsed.conflictPattern.coreLoop).toContain('信息差');
    expect(parsed.characterArchetypes).toHaveLength(1);
    expect(parsed.promptDirective.length).toBeLessThanOrEqual(
      REFERENCE_PROMPT_DIRECTIVE_MAX_LENGTH,
    );
  });

  it('人物原型缺省为空数组，且最多 8 项', () => {
    const withoutArchetypes = {
      goldenThreeChapters: BLUEPRINT_DATA.goldenThreeChapters,
      styleDna: BLUEPRINT_DATA.styleDna,
      conflictPattern: BLUEPRINT_DATA.conflictPattern,
      promptDirective: BLUEPRINT_DATA.promptDirective,
    };
    expect(referenceBlueprintDataSchema.parse(withoutArchetypes).characterArchetypes).toEqual([]);

    const tooMany = Array.from({ length: 9 }, () => ({
      roleType: '功能位',
      traits: '特征',
      dynamicWithProtagonist: '关系',
    }));
    expect(
      referenceBlueprintDataSchema.safeParse({ ...BLUEPRINT_DATA, characterArchetypes: tooMany })
        .success,
    ).toBe(false);
  });

  it('promptDirective 超过 3000 字被拒绝', () => {
    expect(
      referenceBlueprintDataSchema.safeParse({
        ...BLUEPRINT_DATA,
        promptDirective: 'x'.repeat(REFERENCE_PROMPT_DIRECTIVE_MAX_LENGTH + 1),
      }).success,
    ).toBe(false);
  });

  it('拒绝未知蓝图字段（防止模型输出污染落库结构）', () => {
    expect(
      referenceBlueprintDataSchema.safeParse({ ...BLUEPRINT_DATA, extraSection: {} }).success,
    ).toBe(false);
    expect(
      referenceBlueprintDataSchema.safeParse({
        ...BLUEPRINT_DATA,
        styleDna: { ...BLUEPRINT_DATA.styleDna, tone: '多余字段' },
      }).success,
    ).toBe(false);
  });

  it('蓝图 DTO 允许 referenceBookId 为 null（原参考书已清理）', () => {
    const parsed = referenceBlueprintDtoSchema.parse({ ...BLUEPRINT_DTO, referenceBookId: null });
    expect(parsed.referenceBookId).toBeNull();
    expect(referenceBlueprintDtoSchema.safeParse({ ...BLUEPRINT_DTO, modelRef: null }).success).toBe(
      true,
    );
    expect(
      referenceBlueprintDtoSchema.safeParse({ ...BLUEPRINT_DTO, estimatedCostUsd: -1 }).success,
    ).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/*                                创建与导入请求                                */
/* -------------------------------------------------------------------------- */

describe('createReferenceBookSchema', () => {
  it('仅书名为必填，其余字段落默认值', () => {
    const parsed = createReferenceBookSchema.parse({ title: '手工录入参考书' });
    expect(parsed.platform).toBe('other');
    expect(parsed.sourceType).toBe('manual_paste');
    expect(parsed.tags).toEqual([]);
    expect(parsed.chapters).toEqual([]);
    expect(parsed.metrics).toEqual({});
  });

  it('可携带样章且最多 50 章', () => {
    const chapter = { title: '第一章', contentText: '正文' };
    expect(
      createReferenceBookSchema.safeParse({ title: '书', chapters: [chapter] }).success,
    ).toBe(true);
    const tooMany = Array.from({ length: 51 }, () => chapter);
    expect(createReferenceBookSchema.safeParse({ title: '书', chapters: tooMany }).success).toBe(
      false,
    );
  });

  it('拒绝空书名与未知字段', () => {
    expect(createReferenceBookSchema.safeParse({ title: '' }).success).toBe(false);
    expect(createReferenceBookSchema.safeParse({ title: '书', unknown: 1 }).success).toBe(false);
  });
});

describe('importReferenceTextSchema', () => {
  it('rawText 单独提供时编码默认 auto', () => {
    const parsed = importReferenceTextSchema.parse({
      title: 'TXT 参考书',
      rawText: '第一章 风起\n正文',
    });
    expect(parsed.encoding).toBe('auto');
    expect(parsed.contentBase64).toBeUndefined();
  });

  it('contentBase64 单独提供可指定编码', () => {
    const parsed = importReferenceTextSchema.parse({
      title: 'GB18030 参考书',
      contentBase64: Buffer.from('第一章 风起').toString('base64'),
      encoding: 'gb18030',
    });
    expect(parsed.encoding).toBe('gb18030');
  });

  it('两者同时提供或均未提供均被拒绝', () => {
    const base64 = Buffer.from('abc').toString('base64');
    expect(
      importReferenceTextSchema.safeParse({ title: '书', rawText: '正文', contentBase64: base64 })
        .success,
    ).toBe(false);
    expect(importReferenceTextSchema.safeParse({ title: '书' }).success).toBe(false);
    expect(importReferenceTextSchema.safeParse({ title: '书', rawText: '   ' }).success).toBe(false);
    expect(importReferenceTextSchema.safeParse({ title: '书', contentBase64: '  ' }).success).toBe(
      false,
    );
  });

  it('拒绝非法 Base64 与未知编码', () => {
    expect(
      importReferenceTextSchema.safeParse({ title: '书', contentBase64: '不合法内容!!' }).success,
    ).toBe(false);
    expect(
      importReferenceTextSchema.safeParse({ title: '书', rawText: '正文', encoding: 'gbk' }).success,
    ).toBe(false);
  });
});

describe('importReferenceEpubSchema', () => {
  it('必须提供 fileBase64，标题可选', () => {
    const base64 = Buffer.from('PK\u0003\u0004').toString('base64');
    const parsed = importReferenceEpubSchema.parse({ fileBase64: base64 });
    expect(parsed.title).toBeUndefined();
    expect(parsed.platform).toBe('other');
    expect(importReferenceEpubSchema.safeParse({}).success).toBe(false);
    expect(importReferenceEpubSchema.safeParse({ fileBase64: '' }).success).toBe(false);
  });
});

describe('importReferenceCatalogSchema', () => {
  it('JSON 格式必须提供 1–100 条条目', () => {
    const item = { title: '书单条目' };
    const parsed = importReferenceCatalogSchema.parse({ format: 'json', items: [item] });
    expect(parsed.items).toHaveLength(1);
    expect(importReferenceCatalogSchema.safeParse({ format: 'json' }).success).toBe(false);
    expect(importReferenceCatalogSchema.safeParse({ format: 'json', items: [] }).success).toBe(false);
    const tooMany = Array.from({ length: MAX_REFERENCE_CATALOG_BATCH + 1 }, () => item);
    expect(
      importReferenceCatalogSchema.safeParse({ format: 'json', items: tooMany }).success,
    ).toBe(false);
  });

  it('CSV 格式必须提供非空 csvText', () => {
    expect(
      importReferenceCatalogSchema.parse({
        format: 'csv',
        csvText: '书名,作者\n某书,某人',
        defaultPlatform: 'qidian',
      }).defaultPlatform,
    ).toBe('qidian');
    expect(importReferenceCatalogSchema.safeParse({ format: 'csv' }).success).toBe(false);
    expect(importReferenceCatalogSchema.safeParse({ format: 'csv', csvText: '   ' }).success).toBe(
      false,
    );
    expect(
      importReferenceCatalogSchema.safeParse({ format: 'xml', csvText: '书名' }).success,
    ).toBe(false);
  });

  it('响应 DTO 统计导入数量与新建列表', () => {
    const parsed = importReferenceCatalogResponseSchema.parse({
      importedCount: 1,
      items: [BOOK_SUMMARY],
    });
    expect(parsed.importedCount).toBe(1);
    expect(parsed.items[0]?.sourceType).toBe('text_import');
  });
});

/* -------------------------------------------------------------------------- */
/*                              列表查询与响应                                  */
/* -------------------------------------------------------------------------- */

describe('referenceBookListQuerySchema', () => {
  it('空查询串落默认分页且筛选字段为 undefined', () => {
    const parsed = referenceBookListQuerySchema.parse({});
    expect(parsed.page).toBe(PAGINATION.defaultPage);
    expect(parsed.pageSize).toBe(PAGINATION.defaultPageSize);
    expect(parsed.platform).toBeUndefined();
    expect(parsed.hasBlueprint).toBeUndefined();
  });

  it('兼容 URL 字符串分页与布尔值', () => {
    const parsed = referenceBookListQuerySchema.parse({
      platform: 'fanqie',
      genre: '都市',
      q: ' 重生 ',
      hasBlueprint: 'true',
      page: '2',
      pageSize: '50',
    });
    expect(parsed.hasBlueprint).toBe(true);
    expect(parsed.page).toBe(2);
    expect(parsed.pageSize).toBe(50);
    expect(parsed.q).toBe('重生');
    expect(referenceBookListQuerySchema.parse({ hasBlueprint: false }).hasBlueprint).toBe(false);
    expect(referenceBookListQuerySchema.parse({ hasBlueprint: 'false' }).hasBlueprint).toBe(false);
  });

  it('空字符串查询参数视为未传', () => {
    const parsed = referenceBookListQuerySchema.parse({ platform: '', q: '', page: '' });
    expect(parsed.platform).toBeUndefined();
    expect(parsed.q).toBeUndefined();
    expect(parsed.page).toBe(PAGINATION.defaultPage);
  });

  it('拒绝未知平台、超长关键字与越界分页', () => {
    expect(referenceBookListQuerySchema.safeParse({ platform: 'tomato' }).success).toBe(false);
    expect(referenceBookListQuerySchema.safeParse({ q: 'x'.repeat(121) }).success).toBe(false);
    expect(
      referenceBookListQuerySchema.safeParse({ pageSize: PAGINATION.maxPageSize + 1 }).success,
    ).toBe(false);
    expect(referenceBookListQuerySchema.safeParse({ page: 0 }).success).toBe(false);
    expect(referenceBookListQuerySchema.safeParse({ unknown: 1 }).success).toBe(false);
  });

  it('列表响应结构', () => {
    const parsed = referenceBookListResponseSchema.parse({
      items: [BOOK_SUMMARY],
      total: 1,
      page: 1,
      pageSize: 20,
    });
    expect(parsed.total).toBe(1);
  });
});

/* -------------------------------------------------------------------------- */
/*                                 AI 拆书请求                                  */
/* -------------------------------------------------------------------------- */

describe('deconstructReferenceBookSchema', () => {
  it('全部字段可选', () => {
    expect(deconstructReferenceBookSchema.parse({})).toEqual({});
  });

  it('接受样章索引 / 角色覆盖 / 关注点', () => {
    const parsed = deconstructReferenceBookSchema.parse({
      title: '自定义蓝图名',
      role: 'critic',
      chapterIndices: [0, 1, 2],
      focusNote: '重点分析章末钩子',
    });
    expect(parsed.role).toBe('critic');
    expect(parsed.chapterIndices).toEqual([0, 1, 2]);
  });

  it('拒绝重复索引、超过 5 项与非法角色 / 超长关注点', () => {
    expect(
      deconstructReferenceBookSchema.safeParse({ chapterIndices: [0, 0, 1] }).success,
    ).toBe(false);
    expect(
      deconstructReferenceBookSchema.safeParse({ chapterIndices: [0, 1, 2, 3, 4, 5] }).success,
    ).toBe(false);
    expect(deconstructReferenceBookSchema.safeParse({ role: 'editor' }).success).toBe(false);
    expect(deconstructReferenceBookSchema.safeParse({ focusNote: 'x'.repeat(1_001) }).success).toBe(
      false,
    );
  });
});

/* -------------------------------------------------------------------------- */
/*                                 蓝图编辑 / 绑定                              */
/* -------------------------------------------------------------------------- */

describe('updateReferenceBlueprintSchema', () => {
  it('至少需要一个待更新字段', () => {
    expect(updateReferenceBlueprintSchema.safeParse({}).success).toBe(false);
    expect(updateReferenceBlueprintSchema.parse({ summary: '新摘要' }).summary).toBe('新摘要');
    expect(
      updateReferenceBlueprintSchema.parse({
        blueprint: { ...BLUEPRINT_DATA, promptDirective: '只借鉴节奏，不复刻桥段' },
      }).blueprint?.promptDirective,
    ).toBe('只借鉴节奏，不复刻桥段');
  });

  it('拒绝空标题与未知平台', () => {
    expect(updateReferenceBlueprintSchema.safeParse({ title: '' }).success).toBe(false);
    expect(
      updateReferenceBlueprintSchema.safeParse({ platformFlavor: 'tomato' }).success,
    ).toBe(false);
  });
});

describe('拆书蓝图库列表查询', () => {
  it('默认分页并支持平台 / 来源参考书 / 关键字', () => {
    const parsed = referenceBlueprintListQuerySchema.parse({
      platformFlavor: 'jjwxc',
      referenceBookId: BOOK_ID,
      q: '钩子',
      page: '1',
      pageSize: '10',
    });
    expect(parsed.platformFlavor).toBe('jjwxc');
    expect(parsed.pageSize).toBe(10);
    expect(referenceBlueprintListQuerySchema.parse({}).page).toBe(PAGINATION.defaultPage);
    expect(
      referenceBlueprintListQuerySchema.safeParse({ referenceBookId: 'not-a-uuid' }).success,
    ).toBe(false);
  });

  it('响应结构包含蓝图 DTO 列表', () => {
    const parsed = referenceBlueprintListResponseSchema.parse({
      items: [BLUEPRINT_DTO],
      total: 1,
      page: 1,
      pageSize: 20,
    });
    expect(parsed.items[0]?.title).toContain('拆书蓝图');
  });
});

describe('作品 ↔ 蓝图绑定契约', () => {
  it('绑定响应允许蓝图未绑定（null）', () => {
    const bound = bookReferenceBindingResponseSchema.parse({
      bookId: BOOK_ID,
      blueprint: BLUEPRINT_DTO,
    });
    expect(bound.blueprint?.id).toBe(BLUEPRINT_ID);
    expect(
      bookReferenceBindingResponseSchema.parse({ bookId: BOOK_ID, blueprint: null }).blueprint,
    ).toBeNull();
  });

  it('绑定请求要求 uuid 或 null（null 表示解绑）', () => {
    expect(updateBookReferenceBindingSchema.parse({ blueprintId: BLUEPRINT_ID }).blueprintId).toBe(
      BLUEPRINT_ID,
    );
    expect(updateBookReferenceBindingSchema.parse({ blueprintId: null }).blueprintId).toBeNull();
    expect(updateBookReferenceBindingSchema.safeParse({}).success).toBe(false);
    expect(updateBookReferenceBindingSchema.safeParse({ blueprintId: 'abc' }).success).toBe(false);
  });
});
