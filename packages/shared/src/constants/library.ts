/**
 * 参考书库（Reference Library）领域枚举与安全上限常量。
 *
 * 服务端（Drizzle 列默认值 / 导入校验）、`packages/agents`（拆书 Prompt 与上下文注入）
 * 与前端（平台筛选器、来源徽标、导入弹窗）必须共用此处的字面量与中文展示名，
 * 禁止各自硬编码，避免跨包枚举漂移。
 */

/* -------------------------------------------------------------------------- */
/*                                  平台风味                                   */
/* -------------------------------------------------------------------------- */

/**
 * 参考书平台风味：番茄 / 起点 / 晋江 / 纵横 / 通用。
 *
 * 这里只是「风味标签」，用于聚合市场风向与提示词风格倾向，
 * 不代表任何平台授权的全文抓取；素材一律来自用户本地合规导入。
 */
export const REFERENCE_PLATFORMS = [
  'fanqie',
  'qidian',
  'jjwxc',
  'zongheng',
  'other',
] as const;

export type ReferencePlatform = (typeof REFERENCE_PLATFORMS)[number];

/** 平台风味中文展示名（筛选项、芯片徽标与蓝图卡片共用）。 */
export const REFERENCE_PLATFORM_LABELS = {
  fanqie: '番茄风味',
  qidian: '起点风味',
  jjwxc: '晋江风味',
  zongheng: '纵横风味',
  other: '通用/其他',
} as const satisfies Record<ReferencePlatform, string>;

/**
 * 平台风味中英文别名表（CSV/JSON 书单导入与手工录入共用）。
 * 键已是归一化形态（小写、去空白），值即最终枚举值。
 */
export const REFERENCE_PLATFORM_ALIASES = {
  fanqie: 'fanqie',
  番茄: 'fanqie',
  番茄小说: 'fanqie',
  番茄网: 'fanqie',
  qidian: 'qidian',
  起点: 'qidian',
  起点中文网: 'qidian',
  起点读书: 'qidian',
  jjwxc: 'jjwxc',
  晋江: 'jjwxc',
  晋江文学城: 'jjwxc',
  晋江文学: 'jjwxc',
  zongheng: 'zongheng',
  纵横: 'zongheng',
  纵横中文网: 'zongheng',
  纵横小说: 'zongheng',
} as const satisfies Record<string, ReferencePlatform>;

/* -------------------------------------------------------------------------- */
/*                                  来源类型                                   */
/* -------------------------------------------------------------------------- */

/**
 * 参考书来源类型（仅 4 种 100% 合规的本地输入通道）：
 * - `text_import` TXT / Markdown 文本或文件
 * - `epub_import` 标准 EPUB 文件
 * - `catalog_csv` 市场书单 CSV / JSON 批量导入
 * - `manual_paste` 手工新建 / 粘贴样章
 */
export const REFERENCE_SOURCE_TYPES = [
  'text_import',
  'epub_import',
  'catalog_csv',
  'manual_paste',
] as const;

export type ReferenceSourceType = (typeof REFERENCE_SOURCE_TYPES)[number];

/** 来源类型中文展示名（参考书卡片来源徽标共用）。 */
export const REFERENCE_SOURCE_TYPE_LABELS = {
  text_import: '文本导入',
  epub_import: 'EPUB 导入',
  catalog_csv: '书单导入',
  manual_paste: '手工录入',
} as const satisfies Record<ReferenceSourceType, string>;

/* -------------------------------------------------------------------------- */
/*                                  文本编码                                   */
/* -------------------------------------------------------------------------- */

/** 导入文本编码：`auto` 先严格 UTF-8 尝试，失败自动回退 GB18030。 */
export const REFERENCE_IMPORT_ENCODINGS = ['auto', 'utf-8', 'gb18030'] as const;

export type ReferenceImportEncoding = (typeof REFERENCE_IMPORT_ENCODINGS)[number];

/** 编码选项中文展示名（导入弹窗下拉框共用）。 */
export const REFERENCE_IMPORT_ENCODING_LABELS = {
  auto: '自动识别',
  'utf-8': 'UTF-8',
  gb18030: 'GB18030（国标）',
} as const satisfies Record<ReferenceImportEncoding, string>;

/* -------------------------------------------------------------------------- */
/*                                  安全上限                                   */
/* -------------------------------------------------------------------------- */

/** 单本参考书单次导入的最大章节数（防御性上限，避免一次写入过多行）。 */
export const MAX_REFERENCE_CHAPTERS_PER_IMPORT = 200;

/** 单次批量书单导入的最大条目数。 */
export const MAX_REFERENCE_CATALOG_BATCH = 100;

/** 单次 AI 拆书可选的最大样章数。 */
export const MAX_REFERENCE_DECONSTRUCT_CHAPTERS = 5;

/** AI 拆书默认取样章数（前 N 章）。 */
export const DEFAULT_REFERENCE_DECONSTRUCT_CHAPTERS = 3;

/**
 * 单次文本导入的最大原始字节数（4 MB）。
 * 路由 `bodyLimit` 取 6 MB 以容纳 base64 编码后的膨胀（≈ 4/3）。
 */
export const MAX_REFERENCE_TEXT_BYTES = 4 * 1024 * 1024;

/** 手工新建参考书时单次可附带的样章数量上限。 */
export const MAX_REFERENCE_MANUAL_CHAPTERS = 50;

/** 平台风味展示名兜底：未知值原样返回，避免前端渲染崩溃。 */
export function resolveReferencePlatformLabel(platform: string): string {
  return (REFERENCE_PLATFORM_LABELS as Record<string, string | undefined>)[platform] ?? platform;
}

/** 来源类型展示名兜底：未知值原样返回。 */
export function resolveReferenceSourceTypeLabel(sourceType: string): string {
  return (
    (REFERENCE_SOURCE_TYPE_LABELS as Record<string, string | undefined>)[sourceType] ?? sourceType
  );
}
