<script setup lang="ts">
import {
  REFERENCE_PLATFORMS,
  REFERENCE_PLATFORM_LABELS,
  referencePlatformSchema,
  type BookDto,
  type ReferenceBlueprintDto,
  type UpdateReferenceBlueprintInputPayload,
} from '@fanxiaoshuo/shared';
import {
  NAlert,
  NButton,
  NIcon,
  NInput,
  NPagination,
  NSelect,
  NSpin,
  NTag,
  useDialog,
  useMessage,
} from 'naive-ui';
import {
  CloudUploadOutline,
  CreateOutline,
  DocumentTextOutline,
  HardwareChipOutline,
  LayersOutline,
  LibraryOutline,
  RefreshOutline,
  SearchOutline,
  ShieldCheckmarkOutline,
  SparklesOutline,
} from '@vicons/ionicons5';
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { booksApi } from '@/api/books';
import { describeError } from '@/api/errors';
import BlueprintDetailDrawer from '@/components/library/BlueprintDetailDrawer.vue';
import DeconstructModal from '@/components/library/DeconstructModal.vue';
import ImportReferenceModal, { type ImportTabKey } from '@/components/library/ImportReferenceModal.vue';
import ReferenceBookDetail from '@/components/library/ReferenceBookDetail.vue';
import { useLibraryStore } from '@/stores/library';
import { formatDateTime, formatInteger, formatUsd, formatWordCount } from '@/utils/format';

/**
 * 参考书库与拆书中心 `/library`。
 *
 * 双标签页：
 * - 「参考书库」左侧库列表 + 右栏详情（按需阅读单章、一键 AI 拆书）；
 * - 「拆书蓝图库」卡片网格 + 可视化详情抽屉（在线精调、应用到作品）。
 *
 * 合规说明常驻顶栏：只允许自有 / 公版 / 个人整理素材，AI 拆书仅提炼节奏与文风规律。
 */

const store = useLibraryStore();
const router = useRouter();
const message = useMessage();
const dialog = useDialog();

type LibraryTabKey = 'books' | 'blueprints';
const activeTab = ref<LibraryTabKey>('books');

const importVisible = ref(false);
const importTab = ref<ImportTabKey>('text');
const deconstructVisible = ref(false);
const blueprintVisible = ref(false);

const books = ref<BookDto[]>([]);
const booksError = ref<string | null>(null);

const keywordInput = ref(store.qFilter);
const blueprintKeywordInput = ref(store.blueprintQFilter);

let keywordTimer: ReturnType<typeof setTimeout> | null = null;
let blueprintKeywordTimer: ReturnType<typeof setTimeout> | null = null;

const platformOptions = [
  { label: '全部平台', value: '' },
  ...REFERENCE_PLATFORMS.map((platform) => ({
    label: REFERENCE_PLATFORM_LABELS[platform],
    value: platform as string,
  })),
];

const blueprintPlatformOptions = platformOptions;

const hasBlueprintOptions = [
  { label: '全部拆书状态', value: 'all' },
  { label: '仅已拆书', value: 'yes' },
  { label: '仅未拆书', value: 'no' },
];

const platformModel = computed<string>({
  get: () => store.platformFilter ?? '',
  set: (value) => {
    const parsed = referencePlatformSchema.safeParse(value);
    store.setPlatformFilter(parsed.success ? parsed.data : null);
    void reloadBooks();
  },
});

const hasBlueprintModel = computed<string>({
  get: () => {
    if (store.hasBlueprintFilter === null) {
      return 'all';
    }
    return store.hasBlueprintFilter ? 'yes' : 'no';
  },
  set: (value) => {
    store.setHasBlueprintFilter(value === 'all' ? null : value === 'yes');
    void reloadBooks();
  },
});

const blueprintPlatformModel = computed<string>({
  get: () => store.blueprintPlatformFilter ?? '',
  set: (value) => {
    const parsed = referencePlatformSchema.safeParse(value);
    store.setBlueprintPlatformFilter(parsed.success ? parsed.data : null);
    void reloadBlueprints();
  },
});

const activeBookId = computed(() => store.activeBook?.id ?? null);

const summary = computed(() => ({
  books: store.totalBooks,
  blueprints: store.totalBlueprints,
  chapters: store.books.reduce((sum, book) => sum + book.chapterCount, 0),
  words: store.books.reduce((sum, book) => sum + book.totalWordCount, 0),
}));

const errorText = computed<string | null>(
  () => store.error ?? store.booksError ?? store.blueprintsError ?? booksError.value,
);

async function reloadBooks(): Promise<void> {
  await store.loadBooks();
}

async function reloadBlueprints(): Promise<void> {
  await store.loadBlueprints();
}

async function loadShelfBooks(): Promise<void> {
  booksError.value = null;
  try {
    const response = await booksApi.list({ includeDeleted: 'exclude' });
    books.value = response.items;
  } catch (error) {
    booksError.value = describeError(error);
  }
}

function dismissErrors(): void {
  store.clearError();
  store.booksError = null;
  store.blueprintsError = null;
  booksError.value = null;
}

function handleKeywordInput(value: string): void {
  keywordInput.value = value;
  if (keywordTimer !== null) {
    clearTimeout(keywordTimer);
  }
  keywordTimer = setTimeout(() => {
    keywordTimer = null;
    store.setQFilter(value);
    void reloadBooks();
  }, 300);
}

function handleBlueprintKeywordInput(value: string): void {
  blueprintKeywordInput.value = value;
  if (blueprintKeywordTimer !== null) {
    clearTimeout(blueprintKeywordTimer);
  }
  blueprintKeywordTimer = setTimeout(() => {
    blueprintKeywordTimer = null;
    store.setBlueprintQFilter(value);
    void reloadBlueprints();
  }, 300);
}

function resetBookFilters(): void {
  if (keywordTimer !== null) {
    clearTimeout(keywordTimer);
    keywordTimer = null;
  }
  keywordInput.value = '';
  store.resetBookFilters();
  void reloadBooks();
}

function resetBlueprintFilters(): void {
  if (blueprintKeywordTimer !== null) {
    clearTimeout(blueprintKeywordTimer);
    blueprintKeywordTimer = null;
  }
  blueprintKeywordInput.value = '';
  store.resetBlueprintFilters();
  void reloadBlueprints();
}

function openImport(tab: ImportTabKey): void {
  importTab.value = tab;
  importVisible.value = true;
}

async function handleImported(payload: { bookId: string | null; count: number }): Promise<void> {
  await Promise.all([reloadBooks(), reloadBlueprints()]);
  if (payload.bookId !== null) {
    await store.selectBook(payload.bookId);
    activeTab.value = 'books';
  }
}

async function selectBook(refBookId: string): Promise<void> {
  activeTab.value = 'books';
  const detail = await store.selectBook(refBookId);
  if (detail === null && store.error !== null) {
    message.error(store.error);
  }
}

async function readChapter(chapterId: string): Promise<void> {
  const chapter = await store.openChapter(chapterId);
  if (chapter === null && store.error !== null) {
    message.error(store.error);
  }
}

function closeChapter(): void {
  store.closeChapter();
}

function openDeconstruct(): void {
  if (store.activeBook === null) {
    message.warning('请先选择一本参考书');
    return;
  }
  deconstructVisible.value = true;
}

async function handleDeconstructed(blueprint: ReferenceBlueprintDto): Promise<void> {
  await store.openBlueprint(blueprint.id);
  blueprintVisible.value = true;
  await Promise.all([reloadBooks(), reloadBlueprints()]);
}

function confirmDeleteBook(refBookId: string): void {
  const book = store.activeBook?.id === refBookId ? store.activeBook : null;
  dialog.warning({
    title: '删除参考书',
    content: `确认删除「${book?.title ?? '这本参考书'}」？样章正文会被清理，但已拆出的风格蓝图会完整保留并可继续绑定作品。`,
    positiveText: '删除参考书',
    negativeText: '取消',
    onPositiveClick: () => {
      void store.deleteBook(refBookId).then(
        (ok) => {
          if (ok) {
            message.success('参考书已删除，拆书蓝图仍然保留');
            void reloadBooks();
          } else {
            message.error(store.error ?? '删除失败');
          }
        },
        (error: unknown) => message.error(describeError(error)),
      );
    },
  });
}

async function openBlueprint(blueprintId: string): Promise<void> {
  const blueprint = await store.openBlueprint(blueprintId);
  if (blueprint === null) {
    message.error(store.error ?? '蓝图加载失败');
    return;
  }
  blueprintVisible.value = true;
}

async function saveBlueprint(payload: UpdateReferenceBlueprintInputPayload): Promise<void> {
  const blueprint = store.activeBlueprint;
  if (blueprint === null) {
    return;
  }
  const updated = await store.updateBlueprint(blueprint.id, payload);
  if (updated === null) {
    message.error(store.error ?? '保存失败');
    return;
  }
  message.success('蓝图已保存，绑定的作品将即时生效');
}

function confirmDeleteBlueprint(blueprintId: string): void {
  const blueprint = store.activeBlueprint;
  dialog.warning({
    title: '删除拆书蓝图',
    content: `确认删除「${blueprint?.title ?? '这份蓝图'}」？绑定该蓝图的作将自动解绑并恢复默认写作上下文。`,
    positiveText: '删除蓝图',
    negativeText: '取消',
    onPositiveClick: () => {
      void store.deleteBlueprint(blueprintId).then(
        (ok) => {
          if (ok) {
            message.success('蓝图已删除');
            blueprintVisible.value = false;
            void reloadBlueprints();
            void reloadBooks();
          } else {
            message.error(store.error ?? '删除失败');
          }
        },
        (error: unknown) => message.error(describeError(error)),
      );
    },
  });
}

function handleBound(bookId: string): void {
  const book = books.value.find((item) => item.id === bookId);
  message.success(`已应用到《${book?.title ?? '作品'}》`);
}

function goToModels(): void {
  void router.push('/models');
}

onMounted(async () => {
  await Promise.all([reloadBooks(), reloadBlueprints(), loadShelfBooks()]);
});

onUnmounted(() => {
  if (keywordTimer !== null) {
    clearTimeout(keywordTimer);
  }
  if (blueprintKeywordTimer !== null) {
    clearTimeout(blueprintKeywordTimer);
  }
});
</script>

<template>
  <div class="fx-page fx-lib-page">
    <section class="fx-panel">
      <div class="fx-panel__head">
        <div class="fx-inline">
          <span class="fx-panel__icon">
            <n-icon size="16"><library-outline /></n-icon>
          </span>
          <div>
            <div class="fx-panel__title">参考书库与拆书中心</div>
            <div class="fx-panel__subtitle">
              合规导入自有 / 公版素材与市场书单，AI 拆书提炼黄金三章节奏、文风 DNA 与冲突公式，
              一键绑定作品即可驱动章内 AI 写作与批量流水线。
            </div>
          </div>
        </div>
        <div class="fx-panel__actions">
          <n-button size="small" quaternary :loading="store.booksLoading" @click="reloadBooks">
            <template #icon>
              <n-icon><refresh-outline /></n-icon>
            </template>
            刷新
          </n-button>
          <n-button size="small" secondary @click="openImport('text')">
            <template #icon>
              <n-icon><document-text-outline /></n-icon>
            </template>
            导入 TXT / MD
          </n-button>
          <n-button size="small" secondary @click="openImport('epub')">
            <template #icon>
              <n-icon><cloud-upload-outline /></n-icon>
            </template>
            导入 EPUB
          </n-button>
          <n-button size="small" secondary @click="openImport('catalog')">
            <template #icon>
              <n-icon><layers-outline /></n-icon>
            </template>
            导入书单
          </n-button>
          <n-button size="small" type="primary" @click="openImport('manual')">
            <template #icon>
              <n-icon><create-outline /></n-icon>
            </template>
            手动录入
          </n-button>
        </div>
      </div>

      <div class="fx-panel__body">
        <div class="fx-lib-compliance">
          <n-icon size="15"><shield-checkmark-outline /></n-icon>
          <span>
            仅导入自有 / 公版 / 个人整理素材；AI 拆书只提炼节奏与文风规律，严禁照搬原著桥段、人物姓名与专有名词。
          </span>
        </div>

        <n-alert v-if="errorText !== null" type="error" :bordered="false" closable style="margin-bottom: 14px" @close="dismissErrors">
          <div class="fx-inline" style="justify-content: space-between; gap: 12px">
            <span>{{ errorText }}</span>
            <n-button v-if="store.needsModelSetup" size="tiny" type="primary" @click="goToModels">
              <template #icon>
                <n-icon><hardware-chip-outline /></n-icon>
              </template>
              去配置模型
            </n-button>
          </div>
        </n-alert>

        <div class="fx-lib-kpis">
          <div class="fx-lib-kpi">
            <span class="fx-lib-kpi__label">参考书</span>
            <span class="fx-lib-kpi__value">{{ formatInteger(summary.books) }}</span>
          </div>
          <div class="fx-lib-kpi">
            <span class="fx-lib-kpi__label">拆书蓝图</span>
            <span class="fx-lib-kpi__value fx-lib-kpi__value--accent">{{ formatInteger(summary.blueprints) }}</span>
          </div>
          <div class="fx-lib-kpi">
            <span class="fx-lib-kpi__label">当前页样章</span>
            <span class="fx-lib-kpi__value">{{ formatInteger(summary.chapters) }}</span>
          </div>
          <div class="fx-lib-kpi">
            <span class="fx-lib-kpi__label">当前页素材字数</span>
            <span class="fx-lib-kpi__value">{{ formatWordCount(summary.words) }}</span>
          </div>
        </div>

        <div class="fx-lib-tabs" role="tablist" aria-label="参考书库视图">
          <button
            type="button"
            role="tab"
            class="fx-lib-tabs__item"
            :class="{ 'is-active': activeTab === 'books' }"
            :aria-selected="activeTab === 'books'"
            @click="activeTab = 'books'"
          >
            <n-icon size="14"><document-text-outline /></n-icon>
            参考书库
            <span class="fx-lib-tabs__count">{{ formatInteger(store.totalBooks) }}</span>
          </button>
          <button
            type="button"
            role="tab"
            class="fx-lib-tabs__item"
            :class="{ 'is-active': activeTab === 'blueprints' }"
            :aria-selected="activeTab === 'blueprints'"
            @click="activeTab = 'blueprints'"
          >
            <n-icon size="14"><sparkles-outline /></n-icon>
            拆书蓝图库
            <span class="fx-lib-tabs__count">{{ formatInteger(store.totalBlueprints) }}</span>
          </button>
        </div>

        <!-- 参考书库 -->
        <template v-if="activeTab === 'books'">
          <div class="fx-lib-filters">
            <n-select v-model:value="platformModel" size="small" :options="platformOptions" style="width: 150px" />
            <n-select v-model:value="hasBlueprintModel" size="small" :options="hasBlueprintOptions" style="width: 150px" />
            <n-input
              :value="keywordInput"
              size="small"
              clearable
              placeholder="搜索书名 / 作者 / 标签 / 简介"
              style="flex: 1; min-width: 200px"
              @update:value="handleKeywordInput"
            >
              <template #prefix>
                <n-icon size="14"><search-outline /></n-icon>
              </template>
            </n-input>
            <n-button size="small" quaternary @click="resetBookFilters">重置</n-button>
          </div>

          <div class="fx-lib-layout">
            <aside class="fx-lib-list">
              <n-spin :show="store.booksLoading">
                <div v-if="store.isBooksEmpty" class="fx-empty">
                  {{
                    store.hasBookFilters
                      ? '没有匹配的参考书，试试调整平台或关键字筛选。'
                      : '书库还是空的。先导入一份 TXT / EPUB 样章，或批量导入番茄 / 起点风向书单。'
                  }}
                </div>
                <div v-else class="fx-lib-book-list">
                  <button
                    v-for="book in store.books"
                    :key="book.id"
                    type="button"
                    class="fx-lib-book"
                    :class="{ 'is-active': activeBookId === book.id }"
                    @click="selectBook(book.id)"
                  >
                    <div class="fx-lib-book__head">
                      <strong class="fx-lib-book__title">{{ book.title }}</strong>
                      <n-tag size="tiny" round :bordered="false" type="info">
                        {{ REFERENCE_PLATFORM_LABELS[book.platform] }}
                      </n-tag>
                    </div>
                    <div class="fx-lib-book__meta">
                      <span>{{ book.author.trim().length > 0 ? book.author : '作者未标注' }}</span>
                      <span v-if="book.genre.trim().length > 0">· {{ book.genre }}</span>
                    </div>
                    <div class="fx-lib-book__stats">
                      <span>{{ book.chapterCount }} 章</span>
                      <span>{{ formatWordCount(book.totalWordCount) }}</span>
                      <n-tag v-if="book.hasBlueprint" size="tiny" round :bordered="false" type="success">
                        已拆书
                      </n-tag>
                      <n-tag v-else size="tiny" round :bordered="false">待拆书</n-tag>
                    </div>
                  </button>
                </div>
              </n-spin>

              <n-pagination
                v-if="store.totalBookPages > 1"
                :page="store.bookPage"
                :page-count="store.totalBookPages"
                :page-size="store.bookPageSize"
                size="small"
                style="margin-top: 12px"
                @update:page="(page: number) => store.goToBookPage(page)"
              />
            </aside>

            <main class="fx-lib-main">
              <reference-book-detail
                :book="store.activeBook"
                :loading="store.activeBookLoading"
                :chapter="store.activeChapter"
                :chapter-loading="store.activeChapterLoading"
                :deconstructing="store.deconstructing"
                :deleting="store.deletingBookId === store.activeBook?.id"
                @deconstruct="openDeconstruct"
                @read-chapter="readChapter"
                @close-chapter="closeChapter"
                @delete="confirmDeleteBook"
                @open-blueprint="openBlueprint"
              />
            </main>
          </div>
        </template>

        <!-- 拆书蓝图库 -->
        <template v-else>
          <div class="fx-lib-filters">
            <n-select
              v-model:value="blueprintPlatformModel"
              size="small"
              :options="blueprintPlatformOptions"
              style="width: 150px"
            />
            <n-input
              :value="blueprintKeywordInput"
              size="small"
              clearable
              placeholder="搜索蓝图标题 / 摘要"
              style="flex: 1; min-width: 200px"
              @update:value="handleBlueprintKeywordInput"
            >
              <template #prefix>
                <n-icon size="14"><search-outline /></n-icon>
              </template>
            </n-input>
            <n-button size="small" quaternary @click="resetBlueprintFilters">重置</n-button>
            <n-button size="small" quaternary :loading="store.blueprintsLoading" @click="reloadBlueprints">
              <template #icon>
                <n-icon><refresh-outline /></n-icon>
              </template>
              刷新蓝图
            </n-button>
          </div>

          <n-spin :show="store.blueprintsLoading">
            <div v-if="store.isBlueprintsEmpty" class="fx-empty">
              还没有拆书蓝图。先导入参考书并点击「AI 拆书」，即可在这里可视化精调与一键应用到作品。
            </div>
            <div v-else class="fx-lib-blueprint-grid">
              <article
                v-for="blueprint in store.blueprints"
                :key="blueprint.id"
                class="fx-lib-blueprint-card"
                @click="openBlueprint(blueprint.id)"
              >
                <div class="fx-lib-blueprint-card__head">
                  <strong>{{ blueprint.title }}</strong>
                  <n-tag size="tiny" round :bordered="false" type="info">
                    {{ REFERENCE_PLATFORM_LABELS[blueprint.platformFlavor] }}
                  </n-tag>
                </div>
                <p class="fx-lib-blueprint-card__summary">
                  {{ blueprint.summary.trim().length > 0 ? blueprint.summary : '尚无摘要，点击查看完整蓝图。' }}
                </p>
                <div v-if="blueprint.blueprint.styleDna.signatureTechniques.length > 0" class="fx-lib-badges">
                  <n-tag
                    v-for="technique in blueprint.blueprint.styleDna.signatureTechniques.slice(0, 3)"
                    :key="technique"
                    size="tiny"
                    round
                    :bordered="false"
                    type="success"
                  >
                    {{ technique }}
                  </n-tag>
                </div>
                <div class="fx-lib-blueprint-card__foot">
                  <span>{{ blueprint.analyzedChapters }} 章样本</span>
                  <span>·</span>
                  <span>{{ formatUsd(blueprint.estimatedCostUsd) }}</span>
                  <span>·</span>
                  <span>{{ formatDateTime(blueprint.updatedAt) }}</span>
                  <span v-if="blueprint.referenceBookId === null" class="fx-tertiary">· 蓝图独立留存</span>
                </div>
              </article>
            </div>
          </n-spin>

          <n-pagination
            v-if="store.totalBlueprintPages > 1"
            :page="store.blueprintPage"
            :page-count="store.totalBlueprintPages"
            :page-size="store.blueprintPageSize"
            size="small"
            style="margin-top: 14px"
            @update:page="(page: number) => store.goToBlueprintPage(page)"
          />
        </template>

        <div v-if="booksError !== null" class="fx-form-hint" style="margin-top: 12px">
          书架加载失败：{{ booksError }}。仍可正常拆书与编辑蓝图，但「应用到作品」暂不可用。
        </div>
      </div>
    </section>

    <import-reference-modal
      v-model:show="importVisible"
      :initial-tab="importTab"
      @imported="handleImported"
    />

    <deconstruct-modal
      v-model:show="deconstructVisible"
      :book="store.activeBook"
      @deconstructed="handleDeconstructed"
    />

    <blueprint-detail-drawer
      v-model:show="blueprintVisible"
      :blueprint="store.activeBlueprint"
      :books="books"
      @save="saveBlueprint"
      @delete="confirmDeleteBlueprint"
      @bound="handleBound"
    />
  </div>
</template>
