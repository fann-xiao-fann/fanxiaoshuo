<script setup lang="ts">
import {
  importReferenceCatalogSchema,
  MAX_REFERENCE_MANUAL_CHAPTERS,
  REFERENCE_IMPORT_ENCODINGS,
  REFERENCE_IMPORT_ENCODING_LABELS,
  REFERENCE_PLATFORMS,
  REFERENCE_PLATFORM_LABELS,
  referenceImportEncodingSchema,
  referencePlatformSchema,
  type ReferenceImportEncoding,
  type ReferencePlatform,
} from '@fanxiaoshuo/shared';
import {
  NAlert,
  NButton,
  NIcon,
  NInput,
  NModal,
  NSelect,
  NTag,
  useMessage,
} from 'naive-ui';
import {
  AddOutline,
  CloseOutline,
  CloudUploadOutline,
  DocumentTextOutline,
  LayersOutline,
  PencilOutline,
  TrashOutline,
} from '@vicons/ionicons5';
import { computed, reactive, ref, watch } from 'vue';
import { useLibraryStore } from '@/stores/library';
import {
  REFERENCE_FILE_SIZE_LIMIT_LABEL,
  formatFileSize,
  readFileAsBase64,
  readFileAsText,
  ReferenceFileError,
  isReferenceEpubFile,
  isReferenceTextFile,
} from '@/utils/file-base64';

/**
 * 参考素材导入弹窗（4 个页签，全部 100% 本地合规输入）。
 *
 * - 文本：粘贴或选择本地 `.txt` / `.md`（Base64 直传，服务端自动识别 UTF-8 / GB18030）；
 * - EPUB：选择标准 `.epub`，服务端零依赖解析 OPF 与 XHTML；
 * - 书单：粘贴 / 选择 `.csv` / `.json`，按首字符自动判定格式；
 * - 手工：逐章录入自行整理的样章。
 */

export type ImportTabKey = 'text' | 'epub' | 'catalog' | 'manual';

const props = withDefaults(
  defineProps<{
    show: boolean;
    initialTab?: ImportTabKey;
  }>(),
  { initialTab: 'text' },
);

const emit = defineEmits<{
  'update:show': [value: boolean];
  imported: [payload: { bookId: string | null; count: number }];
}>();

const store = useLibraryStore();
const message = useMessage();

const TABS: Array<{ key: ImportTabKey; label: string; hint: string }> = [
  { key: 'text', label: '导入 TXT / MD', hint: '粘贴或选择本地文本，自动识别编码与中文章节' },
  { key: 'epub', label: '导入 EPUB', hint: '标准 EPUB 压缩包，自动提取书名、作者与卷章' },
  { key: 'catalog', label: '批量导入书单', hint: 'CSV / JSON 市场书单，最多 100 条' },
  { key: 'manual', label: '手工录入', hint: '逐章录入你自己整理的样章' },
];

const activeTab = ref<ImportTabKey>(props.initialTab);
const formError = ref<string | null>(null);

const platformOptions = REFERENCE_PLATFORMS.map((platform) => ({
  label: REFERENCE_PLATFORM_LABELS[platform],
  value: platform,
}));

const encodingOptions = REFERENCE_IMPORT_ENCODINGS.map((encoding) => ({
  label: REFERENCE_IMPORT_ENCODING_LABELS[encoding],
  value: encoding,
}));

/* 共享元信息字段 */
const title = ref('');
const author = ref('');
const genre = ref('');
const tagsText = ref('');
const synopsis = ref('');
const platform = ref<ReferencePlatform>('other');

const platformModel = computed<string>({
  get: () => platform.value,
  set: (value) => {
    const parsed = referencePlatformSchema.safeParse(value);
    if (parsed.success) {
      platform.value = parsed.data;
    }
  },
});

/* 文本导入 */
const textSource = ref<'paste' | 'file'>('file');
const rawText = ref('');
const textFileBase64 = ref('');
const textFileName = ref('');
const textFileSize = ref(0);
const encoding = ref<ReferenceImportEncoding>('auto');

const encodingModel = computed<string>({
  get: () => encoding.value,
  set: (value) => {
    const parsed = referenceImportEncodingSchema.safeParse(value);
    if (parsed.success) {
      encoding.value = parsed.data;
    }
  },
});

/* EPUB 导入 */
const epubBase64 = ref('');
const epubFileName = ref('');
const epubFileSize = ref(0);
const epubTitle = ref('');
const epubAuthor = ref('');

/* 书单导入 */
const catalogFormat = ref<'csv' | 'json'>('csv');
const catalogText = ref('');
const catalogFileName = ref('');
const catalogDefaultPlatform = ref<ReferencePlatform>('fanqie');

const catalogPlatformModel = computed<string>({
  get: () => catalogDefaultPlatform.value,
  set: (value) => {
    const parsed = referencePlatformSchema.safeParse(value);
    if (parsed.success) {
      catalogDefaultPlatform.value = parsed.data;
    }
  },
});

interface ManualChapterDraft {
  title: string;
  contentText: string;
}

const manualChapters = reactive<ManualChapterDraft[]>([{ title: '', contentText: '' }]);

const busy = computed(() => store.importing);

function splitTokens(value: string): string[] {
  return value
    .split(/[,，、\n]/)
    .map((token) => token.trim())
    .filter((token) => token.length > 0)
    .slice(0, 20);
}

function resetFileInput(inputId: string): void {
  if (typeof document === 'undefined') {
    return;
  }
  const input = document.getElementById(inputId);
  if (input instanceof HTMLInputElement) {
    input.value = '';
  }
}

function resetForms(): void {
  formError.value = null;
  title.value = '';
  author.value = '';
  genre.value = '';
  tagsText.value = '';
  synopsis.value = '';
  platform.value = 'other';
  textSource.value = 'file';
  rawText.value = '';
  textFileBase64.value = '';
  textFileName.value = '';
  textFileSize.value = 0;
  encoding.value = 'auto';
  epubBase64.value = '';
  epubFileName.value = '';
  epubFileSize.value = 0;
  epubTitle.value = '';
  epubAuthor.value = '';
  catalogFormat.value = 'csv';
  catalogText.value = '';
  catalogFileName.value = '';
  catalogDefaultPlatform.value = 'fanqie';
  manualChapters.splice(0, manualChapters.length, { title: '', contentText: '' });
  store.clearError();
}

watch(
  () => props.show,
  (visible) => {
    if (visible) {
      activeTab.value = props.initialTab;
      resetForms();
    }
  },
);

function close(): void {
  emit('update:show', false);
}

function describeFileError(error: unknown): string {
  if (error instanceof ReferenceFileError) {
    return error.message;
  }
  return error instanceof Error ? error.message : '读取本地文件失败，请重试。';
}

async function onTextFileChange(event: Event): Promise<void> {
  const input = event.target;
  if (!(input instanceof HTMLInputElement)) {
    return;
  }
  const file = input.files?.[0];
  if (file === undefined) {
    return;
  }
  if (!isReferenceTextFile(file.name)) {
    formError.value = '请选择 .txt / .md 格式的文本素材。';
    resetFileInput('fx-lib-text-file');
    return;
  }
  try {
    textFileBase64.value = await readFileAsBase64(file);
    textFileName.value = file.name;
    textFileSize.value = file.size;
    if (title.value.trim().length === 0) {
      title.value = file.name.replace(/\.[^.]+$/, '');
    }
    textSource.value = 'file';
    formError.value = null;
  } catch (error) {
    formError.value = describeFileError(error);
    resetFileInput('fx-lib-text-file');
  }
}

async function onEpubFileChange(event: Event): Promise<void> {
  const input = event.target;
  if (!(input instanceof HTMLInputElement)) {
    return;
  }
  const file = input.files?.[0];
  if (file === undefined) {
    return;
  }
  if (!isReferenceEpubFile(file.name)) {
    formError.value = '请选择 .epub 格式的电子书文件。';
    resetFileInput('fx-lib-epub-file');
    return;
  }
  try {
    epubBase64.value = await readFileAsBase64(file);
    epubFileName.value = file.name;
    epubFileSize.value = file.size;
    formError.value = null;
  } catch (error) {
    formError.value = describeFileError(error);
    resetFileInput('fx-lib-epub-file');
  }
}

async function onCatalogFileChange(event: Event): Promise<void> {
  const input = event.target;
  if (!(input instanceof HTMLInputElement)) {
    return;
  }
  const file = input.files?.[0];
  if (file === undefined) {
    return;
  }
  const extension = file.name.slice(file.name.lastIndexOf('.') + 1).toLowerCase();
  if (extension !== 'csv' && extension !== 'json') {
    formError.value = '请选择 .csv 或 .json 格式的书单文件。';
    resetFileInput('fx-lib-catalog-file');
    return;
  }
  try {
    catalogText.value = (await readFileAsText(file)).trim();
    catalogFormat.value = extension === 'json' ? 'json' : 'csv';
    catalogFileName.value = file.name;
    formError.value = null;
  } catch (error) {
    formError.value = describeFileError(error);
    resetFileInput('fx-lib-catalog-file');
  }
}

function detectCatalogFormat(): 'csv' | 'json' {
  const trimmed = catalogText.value.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    return 'json';
  }
  return 'csv';
}

/** JSON 书单允许三种形态：裸数组、`{ items: [] }`、`{ books: [] }`。 */
function parseCatalogJsonItems(text: string): unknown[] | null {
  try {
    const parsed: unknown = JSON.parse(text);
    if (Array.isArray(parsed)) {
      return parsed;
    }
    if (parsed !== null && typeof parsed === 'object') {
      const record = parsed as Record<string, unknown>;
      for (const key of ['items', 'books', 'entries']) {
        const value = record[key];
        if (Array.isArray(value)) {
          return value;
        }
      }
    }
    return null;
  } catch {
    return null;
  }
}

function addManualChapter(): void {
  if (manualChapters.length >= MAX_REFERENCE_MANUAL_CHAPTERS) {
    formError.value = `手工录入最多 ${MAX_REFERENCE_MANUAL_CHAPTERS} 章。`;
    return;
  }
  manualChapters.push({ title: '', contentText: '' });
}

function removeManualChapter(index: number): void {
  if (manualChapters.length <= 1) {
    return;
  }
  manualChapters.splice(index, 1);
}

function requireTitle(): string | null {
  const value = title.value.trim();
  if (value.length === 0) {
    formError.value = '请填写参考书名称。';
    return null;
  }
  return value;
}

function sharedMeta(): {
  title: string;
  author: string;
  platform: ReferencePlatform;
  genre: string;
  tags: string[];
  synopsis: string;
} {
  return {
    title: title.value.trim(),
    author: author.value.trim(),
    platform: platform.value,
    genre: genre.value.trim(),
    tags: splitTokens(tagsText.value),
    synopsis: synopsis.value.trim(),
  };
}

async function submitText(): Promise<void> {
  const bookTitle = requireTitle();
  if (bookTitle === null) {
    return;
  }
  if (textSource.value === 'file') {
    if (textFileBase64.value.length === 0) {
      formError.value = '请先选择要导入的 TXT / MD 文件。';
      return;
    }
    const detail = await store.importText({
      ...sharedMeta(),
      title: bookTitle,
      contentBase64: textFileBase64.value,
      encoding: encoding.value,
    });
    if (detail === null) {
      formError.value = store.error ?? '导入失败';
      return;
    }
    message.success(`已导入《${detail.title}》，共 ${detail.chapterCount} 章`);
    emit('imported', { bookId: detail.id, count: 1 });
    close();
    return;
  }

  if (rawText.value.trim().length === 0) {
    formError.value = '请粘贴需要导入的正文文本。';
    return;
  }
  const detail = await store.importText({
    ...sharedMeta(),
    title: bookTitle,
    rawText: rawText.value,
    encoding: encoding.value,
  });
  if (detail === null) {
    formError.value = store.error ?? '导入失败';
    return;
  }
  message.success(`已导入《${detail.title}》，共 ${detail.chapterCount} 章`);
  emit('imported', { bookId: detail.id, count: 1 });
  close();
}

async function submitEpub(): Promise<void> {
  if (epubBase64.value.length === 0) {
    formError.value = '请先选择 .epub 文件。';
    return;
  }
  const detail = await store.importEpub({
    ...(epubTitle.value.trim().length > 0 ? { title: epubTitle.value.trim() } : {}),
    author: epubAuthor.value.trim() || author.value.trim(),
    platform: platform.value,
    genre: genre.value.trim(),
    tags: splitTokens(tagsText.value),
    synopsis: synopsis.value.trim(),
    fileBase64: epubBase64.value,
  });
  if (detail === null) {
    formError.value = store.error ?? 'EPUB 解析失败，请确认文件完整。';
    return;
  }
  message.success(`已解析《${detail.title}》，共 ${detail.chapterCount} 章`);
  emit('imported', { bookId: detail.id, count: 1 });
  close();
}

async function submitCatalog(): Promise<void> {
  const text = catalogText.value.trim();
  if (text.length === 0) {
    formError.value = '请粘贴或选择 CSV / JSON 书单内容。';
    return;
  }
  const format = detectCatalogFormat();
  if (format === 'json') {
    const items = parseCatalogJsonItems(text);
    if (items === null || items.length === 0) {
      formError.value = 'JSON 书单需为数组，或包含 items / books 数组字段。';
      return;
    }
    const parsed = importReferenceCatalogSchema.safeParse({
      format: 'json',
      items,
      defaultPlatform: catalogDefaultPlatform.value,
    });
    if (!parsed.success) {
      formError.value = `JSON 书单条目格式不正确：${parsed.error.issues
        .slice(0, 2)
        .map((issue) => issue.message)
        .join('；')}`;
      return;
    }
    const response = await store.importCatalog(parsed.data);
    if (response === null) {
      formError.value = store.error ?? '书单导入失败';
      return;
    }
    message.success(`已导入 ${response.importedCount} 条书单`);
    emit('imported', { bookId: null, count: response.importedCount });
    close();
    return;
  }

  const response = await store.importCatalog({
    format: 'csv',
    csvText: text,
    defaultPlatform: catalogDefaultPlatform.value,
  });
  if (response === null) {
    formError.value = store.error ?? '书单导入失败';
    return;
  }
  message.success(`已导入 ${response.importedCount} 条书单`);
  emit('imported', { bookId: null, count: response.importedCount });
  close();
}

async function submitManual(): Promise<void> {
  const bookTitle = requireTitle();
  if (bookTitle === null) {
    return;
  }
  const chapters = manualChapters
    .filter((chapter) => chapter.title.trim().length > 0 || chapter.contentText.trim().length > 0)
    .map((chapter) => ({
      title: chapter.title.trim().length > 0 ? chapter.title.trim() : '未命名样章',
      contentText: chapter.contentText,
    }));
  const detail = await store.createBook({
    ...sharedMeta(),
    title: bookTitle,
    sourceType: 'manual_paste',
    chapters,
  });
  if (detail === null) {
    formError.value = store.error ?? '创建失败';
    return;
  }
  message.success(`已创建《${detail.title}》`);
  emit('imported', { bookId: detail.id, count: 1 });
  close();
}

async function submit(): Promise<void> {
  formError.value = null;
  store.clearError();
  switch (activeTab.value) {
    case 'text':
      await submitText();
      return;
    case 'epub':
      await submitEpub();
      return;
    case 'catalog':
      await submitCatalog();
      return;
    case 'manual':
      await submitManual();
  }
}
</script>

<template>
  <n-modal
    :show="show"
    preset="card"
    title="导入参考素材"
    style="width: 720px; max-width: 94vw"
    :bordered="false"
    :mask-closable="!busy"
    @update:show="(value: boolean) => emit('update:show', value)"
  >
    <div class="fx-lib-import">
      <div class="fx-lib-import__tabs" role="tablist" aria-label="导入通道">
        <button
          v-for="tab in TABS"
          :key="tab.key"
          type="button"
          role="tab"
          class="fx-lib-import__tab"
          :class="{ 'is-active': activeTab === tab.key }"
          :aria-selected="activeTab === tab.key"
          @click="activeTab = tab.key"
        >
          {{ tab.label }}
        </button>
      </div>
      <p class="fx-lib-import__hint">
        {{ TABS.find((tab) => tab.key === activeTab)?.hint }}
      </p>

      <!-- 文本：粘贴 / 本地文件 -->
      <template v-if="activeTab === 'text'">
        <div class="fx-form-grid">
          <label class="fx-form-grid--full fx-lib-field">
            <span class="fx-lib-label">参考书名称</span>
            <n-input v-model:value="title" size="small" :maxlength="200" placeholder="例如：某站爆款开篇样章合集" />
          </label>
          <label class="fx-lib-field">
            <span class="fx-lib-label">作者</span>
            <n-input v-model:value="author" size="small" :maxlength="120" placeholder="可留空" />
          </label>
          <label class="fx-lib-field">
            <span class="fx-lib-label">平台风味</span>
            <n-select v-model:value="platformModel" size="small" :options="platformOptions" />
          </label>
          <label class="fx-lib-field">
            <span class="fx-lib-label">题材</span>
            <n-input v-model:value="genre" size="small" :maxlength="80" placeholder="例如：东方玄幻" />
          </label>
          <label class="fx-lib-field">
            <span class="fx-lib-label">标签（逗号分隔）</span>
            <n-input v-model:value="tagsText" size="small" placeholder="爽文，快节奏，强钩子" />
          </label>
          <label class="fx-lib-field fx-form-grid--full">
            <span class="fx-lib-label">简介 / 备注</span>
            <n-input
              v-model:value="synopsis"
              type="textarea"
              size="small"
              :autosize="{ minRows: 2, maxRows: 4 }"
              :maxlength="5000"
              placeholder="记录这份素材为什么值得拆（可选）"
            />
          </label>
        </div>

        <div class="fx-lib-seg">
          <button
            type="button"
            class="fx-lib-seg__item"
            :class="{ 'is-active': textSource === 'file' }"
            @click="textSource = 'file'"
          >
            <n-icon size="14"><cloud-upload-outline /></n-icon>
            本地文件
          </button>
          <button
            type="button"
            class="fx-lib-seg__item"
            :class="{ 'is-active': textSource === 'paste' }"
            @click="textSource = 'paste'"
          >
            <n-icon size="14"><pencil-outline /></n-icon>
            粘贴文本
          </button>
        </div>

        <template v-if="textSource === 'file'">
          <label class="fx-lib-drop">
            <input
              id="fx-lib-text-file"
              type="file"
              accept=".txt,.md,.markdown,text/plain,text/markdown"
              class="fx-lib-drop__input"
              @change="onTextFileChange"
            />
            <n-icon size="20"><document-text-outline /></n-icon>
            <span class="fx-lib-drop__title">
              {{ textFileName.length > 0 ? textFileName : '选择本地 .txt / .md 文件' }}
            </span>
            <span class="fx-lib-drop__hint">
              {{
                textFileName.length > 0
                  ? `${formatFileSize(textFileSize)} · 已就绪`
                  : `单个文件不超过 ${REFERENCE_FILE_SIZE_LIMIT_LABEL}，自动识别 UTF-8 / GB18030`
              }}
            </span>
          </label>
          <label class="fx-lib-field" style="margin-top: 12px">
            <span class="fx-lib-label">文本编码</span>
            <n-select v-model:value="encodingModel" size="small" :options="encodingOptions" />
          </label>
        </template>

        <label v-else class="fx-lib-field" style="margin-top: 12px">
          <span class="fx-lib-label">正文文本（自动按「第 N 章」切分）</span>
          <n-input
            v-model:value="rawText"
            type="textarea"
            size="small"
            :autosize="{ minRows: 8, maxRows: 16 }"
            placeholder="第一章 风起&#10;正文……"
          />
        </label>
      </template>

      <!-- EPUB -->
      <template v-else-if="activeTab === 'epub'">
        <div class="fx-form-grid">
          <label class="fx-lib-field">
            <span class="fx-lib-label">书名（留空取 EPUB 元信息）</span>
            <n-input v-model:value="epubTitle" size="small" :maxlength="200" placeholder="自动读取" />
          </label>
          <label class="fx-lib-field">
            <span class="fx-lib-label">作者（留空取 EPUB 元信息）</span>
            <n-input v-model:value="epubAuthor" size="small" :maxlength="120" placeholder="自动读取" />
          </label>
          <label class="fx-lib-field">
            <span class="fx-lib-label">平台风味</span>
            <n-select v-model:value="platformModel" size="small" :options="platformOptions" />
          </label>
          <label class="fx-lib-field">
            <span class="fx-lib-label">题材</span>
            <n-input v-model:value="genre" size="small" :maxlength="80" placeholder="例如：都市异能" />
          </label>
          <label class="fx-lib-field fx-form-grid--full">
            <span class="fx-lib-label">标签（逗号分隔）</span>
            <n-input v-model:value="tagsText" size="small" placeholder="公版，经典，慢热" />
          </label>
        </div>

        <label class="fx-lib-drop" style="margin-top: 12px">
          <input
            id="fx-lib-epub-file"
            type="file"
            accept=".epub,application/epub+zip"
            class="fx-lib-drop__input"
            @change="onEpubFileChange"
          />
          <n-icon size="20"><document-text-outline /></n-icon>
          <span class="fx-lib-drop__title">
            {{ epubFileName.length > 0 ? epubFileName : '选择标准 .epub 文件' }}
          </span>
          <span class="fx-lib-drop__hint">
            {{
              epubFileName.length > 0
                ? `${formatFileSize(epubFileSize)} · 已就绪`
                : `仅支持无 DRM 的标准 EPUB，文件不超过 ${REFERENCE_FILE_SIZE_LIMIT_LABEL}`
            }}
          </span>
        </label>
      </template>

      <!-- 书单 CSV / JSON -->
      <template v-else-if="activeTab === 'catalog'">
        <div class="fx-form-grid">
          <label class="fx-lib-field">
            <span class="fx-lib-label">默认平台风味（条目未标注时使用）</span>
            <n-select v-model:value="catalogPlatformModel" size="small" :options="platformOptions" />
          </label>
          <div class="fx-lib-field">
            <span class="fx-lib-label">格式</span>
            <div class="fx-lib-badges">
              <n-tag size="small" :bordered="false" :type="detectCatalogFormat() === 'csv' ? 'info' : 'default'">
                CSV
              </n-tag>
              <n-tag size="small" :bordered="false" :type="detectCatalogFormat() === 'json' ? 'info' : 'default'">
                JSON
              </n-tag>
              <span class="fx-tertiary" style="font-size: 11px">按内容自动判定</span>
            </div>
          </div>
        </div>

        <label class="fx-lib-drop" style="margin-top: 12px">
          <input
            id="fx-lib-catalog-file"
            type="file"
            accept=".csv,.json,text/csv,application/json"
            class="fx-lib-drop__input"
            @change="onCatalogFileChange"
          />
          <n-icon size="20"><layers-outline /></n-icon>
          <span class="fx-lib-drop__title">
            {{ catalogFileName.length > 0 ? catalogFileName : '选择 .csv / .json 书单文件' }}
          </span>
          <span class="fx-lib-drop__hint">
            {{
              catalogFileName.length > 0
                ? `${catalogFileName} · 已读取 ${catalogText.length} 字符`
                : '表头支持：书名 / 作者 / 平台 / 题材 / 标签 / 简介 / 字数 / 评分 / 热度 / 状态 / 备注'
            }}
          </span>
        </label>

        <label class="fx-lib-field" style="margin-top: 12px">
          <span class="fx-lib-label">或粘贴书单内容（最多 100 条）</span>
          <n-input
            v-model:value="catalogText"
            type="textarea"
            size="small"
            :autosize="{ minRows: 8, maxRows: 16 }"
            placeholder="书名,作者,平台,题材,标签,简介 / 长夜灯河,砚青,番茄,东方玄幻,钩子/群像,守夜人故事"
          />
        </label>
      </template>

      <!-- 手工录入 -->
      <template v-else>
        <div class="fx-form-grid">
          <label class="fx-lib-field fx-form-grid--full">
            <span class="fx-lib-label">参考书名称</span>
            <n-input v-model:value="title" size="small" :maxlength="200" placeholder="例如：个人整理的爆款开篇手记" />
          </label>
          <label class="fx-lib-field">
            <span class="fx-lib-label">作者</span>
            <n-input v-model:value="author" size="small" :maxlength="120" placeholder="可留空" />
          </label>
          <label class="fx-lib-field">
            <span class="fx-lib-label">平台风味</span>
            <n-select v-model:value="platformModel" size="small" :options="platformOptions" />
          </label>
          <label class="fx-lib-field">
            <span class="fx-lib-label">题材</span>
            <n-input v-model:value="genre" size="small" :maxlength="80" placeholder="例如：悬疑推理" />
          </label>
          <label class="fx-lib-field">
            <span class="fx-lib-label">标签（逗号分隔）</span>
            <n-input v-model:value="tagsText" size="small" placeholder="开篇，节奏，钩子" />
          </label>
          <label class="fx-lib-field fx-form-grid--full">
            <span class="fx-lib-label">简介 / 备注</span>
            <n-input
              v-model:value="synopsis"
              type="textarea"
              size="small"
              :autosize="{ minRows: 2, maxRows: 4 }"
              :maxlength="5000"
              placeholder="这份素材的看点与适用题材（可选）"
            />
          </label>
        </div>

        <div class="fx-lib-chapters">
          <div class="fx-lib-chapters__head">
            <span class="fx-lib-label">样章（最多 {{ MAX_REFERENCE_MANUAL_CHAPTERS }} 章）</span>
            <n-button size="tiny" quaternary @click="addManualChapter">
              <template #icon>
                <n-icon><add-outline /></n-icon>
              </template>
              添加一章
            </n-button>
          </div>
          <div
            v-for="(chapter, index) in manualChapters"
            :key="`manual-${index}`"
            class="fx-lib-chapter-row"
          >
            <div class="fx-lib-chapter-row__head">
              <span class="fx-tertiary" style="font-size: 11px">第 {{ index + 1 }} 章</span>
              <n-button
                size="tiny"
                quaternary
                type="error"
                :disabled="manualChapters.length <= 1"
                @click="removeManualChapter(index)"
              >
                <template #icon>
                  <n-icon><trash-outline /></n-icon>
                </template>
                移除
              </n-button>
            </div>
            <n-input
              v-model:value="chapter.title"
              size="small"
              :maxlength="200"
              placeholder="章节标题，例如：第一章 风起"
            />
            <n-input
              v-model:value="chapter.contentText"
              type="textarea"
              size="small"
              :autosize="{ minRows: 4, maxRows: 10 }"
              placeholder="粘贴这一章的正文"
            />
          </div>
        </div>
      </template>

      <n-alert
        v-if="formError !== null"
        type="error"
        :bordered="false"
        closable
        style="margin-top: 14px"
        @close="formError = null"
      >
        {{ formError }}
      </n-alert>

      <n-alert type="info" :bordered="false" style="margin-top: 14px">
        仅导入自有、公版或个人整理的素材；AI 拆书只提炼节奏与文风规律，不会照搬原著桥段。
      </n-alert>
    </div>

    <template #footer>
      <div class="fx-modal-footer">
        <n-button size="small" :disabled="busy" @click="close">
          <template #icon>
            <n-icon><close-outline /></n-icon>
          </template>
          取消
        </n-button>
        <n-button size="small" type="primary" :loading="busy" @click="submit">
          <template #icon>
            <n-icon><cloud-upload-outline /></n-icon>
          </template>
          {{ activeTab === 'catalog' ? '批量导入' : activeTab === 'manual' ? '创建参考书' : '开始导入' }}
        </n-button>
      </div>
    </template>
  </n-modal>
</template>
