<script setup lang="ts">
import {
  REFERENCE_PLATFORM_LABELS,
  REFERENCE_PROMPT_DIRECTIVE_MAX_LENGTH,
  type BookDto,
  type ReferenceBlueprintDto,
  type UpdateReferenceBlueprintInputPayload,
} from '@fanxiaoshuo/shared';
import {
  NButton,
  NDrawer,
  NDrawerContent,
  NIcon,
  NInput,
  NModal,
  NSelect,
  NSpin,
  NTag,
  useMessage,
} from 'naive-ui';
import {
  BookOutline,
  LinkOutline,
  SaveOutline,
  SparklesOutline,
  TrashOutline,
  WarningOutline,
} from '@vicons/ionicons5';
import { computed, ref, watch } from 'vue';
import { useLibraryStore } from '@/stores/library';
import { formatDateTime, formatInteger, formatUsd, formatWordCount } from '@/utils/format';

/**
 * 拆书蓝图可视化详情抽屉。
 *
 * 左侧可视化展示黄金三章图谱 / 文风 DNA / 冲突公式 / 人物原型，
 * 右侧（下方）提供 `title`、`summary`、`promptDirective` 的在线精调与保存，
 * 底部可一键「应用到作品」把蓝图绑定到任意活跃书籍。
 */

const props = defineProps<{
  show: boolean;
  blueprint: ReferenceBlueprintDto | null;
  books: BookDto[];
}>();

const emit = defineEmits<{
  'update:show': [value: boolean];
  save: [payload: UpdateReferenceBlueprintInputPayload];
  delete: [blueprintId: string];
  bound: [bookId: string];
}>();

const store = useLibraryStore();
const message = useMessage();

const titleDraft = ref('');
const summaryDraft = ref('');
const promptDirectiveDraft = ref('');
const bindVisible = ref(false);
const bindBookId = ref<string | null>(null);
const bindError = ref<string | null>(null);

const bindOptions = computed(() =>
  props.books.map((book) => ({ label: `${book.title}（${book.genre || '未分类'}）`, value: book.id })),
);

const reader = computed(() => props.blueprint?.blueprint ?? null);

const dirty = computed(() => {
  const blueprint = props.blueprint;
  if (blueprint === null) {
    return false;
  }
  return (
    titleDraft.value.trim() !== blueprint.title ||
    summaryDraft.value.trim() !== blueprint.summary ||
    promptDirectiveDraft.value !== blueprint.blueprint.promptDirective
  );
});

watch(
  () => props.blueprint,
  (blueprint) => {
    titleDraft.value = blueprint?.title ?? '';
    summaryDraft.value = blueprint?.summary ?? '';
    promptDirectiveDraft.value = blueprint?.blueprint.promptDirective ?? '';
    bindError.value = null;
  },
  { immediate: true },
);

watch(
  () => props.show,
  (visible) => {
    if (!visible) {
      bindVisible.value = false;
    }
  },
);

function close(): void {
  emit('update:show', false);
}

function save(): void {
  const blueprint = props.blueprint;
  if (blueprint === null) {
    return;
  }
  if (titleDraft.value.trim().length === 0) {
    message.warning('蓝图标题不能为空');
    return;
  }
  emit('save', {
    title: titleDraft.value.trim(),
    summary: summaryDraft.value.trim(),
    blueprint: {
      ...blueprint.blueprint,
      promptDirective: promptDirectiveDraft.value,
    },
  });
}

function openBind(): void {
  if (props.blueprint === null) {
    return;
  }
  bindBookId.value = props.books[0]?.id ?? null;
  bindError.value = null;
  bindVisible.value = true;
}

async function confirmBind(): Promise<void> {
  const blueprint = props.blueprint;
  if (blueprint === null) {
    return;
  }
  if (bindBookId.value === null) {
    bindError.value = '请选择要应用的作品';
    return;
  }
  const response = await store.bindBlueprintToBook(bindBookId.value, blueprint.id);
  if (response === null) {
    bindError.value = store.error ?? '绑定失败，请稍后重试';
    return;
  }
  const bookTitle = props.books.find((book) => book.id === bindBookId.value)?.title ?? '作品';
  message.success(`已将蓝图应用到《${bookTitle}》`);
  emit('bound', bindBookId.value);
  bindVisible.value = false;
}
</script>

<template>
  <n-drawer :show="show" :width="720" placement="right" @update:show="(value: boolean) => emit('update:show', value)">
    <n-drawer-content closable>
      <template #header>
        <div class="fx-lib-reader__head">
          <n-icon size="16"><sparkles-outline /></n-icon>
          <span>{{ blueprint?.title ?? '拆书蓝图' }}</span>
          <n-tag v-if="blueprint !== null" size="tiny" round :bordered="false" type="info">
            {{ REFERENCE_PLATFORM_LABELS[blueprint.platformFlavor] }}
          </n-tag>
        </div>
      </template>

      <div v-if="blueprint === null || reader === null" class="fx-empty">正在加载蓝图详情…</div>

      <div v-else class="fx-lib-blueprint">
        <div class="fx-lib-blueprint__meta">
          <div class="fx-lib-metric">
            <span class="fx-lib-metric__label">取样章数</span>
            <span class="fx-lib-metric__value">{{ blueprint.analyzedChapters }} 章</span>
          </div>
          <div class="fx-lib-metric">
            <span class="fx-lib-metric__label">Token（入 / 出）</span>
            <span class="fx-lib-metric__value">
              {{ formatInteger(blueprint.inputTokens) }} / {{ formatInteger(blueprint.outputTokens) }}
            </span>
          </div>
          <div class="fx-lib-metric">
            <span class="fx-lib-metric__label">预估成本</span>
            <span class="fx-lib-metric__value">{{ formatUsd(blueprint.estimatedCostUsd) }}</span>
          </div>
          <div class="fx-lib-metric">
            <span class="fx-lib-metric__label">更新时间</span>
            <span class="fx-lib-metric__value">{{ formatDateTime(blueprint.updatedAt) }}</span>
          </div>
        </div>

        <div class="fx-lib-blueprint__origin">
          <n-icon size="13"><book-outline /></n-icon>
          <span v-if="blueprint.referenceBookId !== null">来源参考书仍保留，可随时重新拆解。</span>
          <span v-else>原参考书已清理，本蓝图仍可独立复用与绑定。</span>
          <span v-if="blueprint.modelRef !== null" class="fx-tertiary">· {{ blueprint.modelRef }}</span>
        </div>

        <!-- 黄金三章 -->
        <section class="fx-lib-blueprint__section">
          <h3 class="fx-lib-block__title">黄金三章节奏图谱</h3>
          <div class="fx-lib-golden">
            <div class="fx-lib-golden__card fx-lib-golden__card--hook">
              <span class="fx-lib-golden__label">开篇钩子</span>
              <p>{{ reader.goldenThreeChapters.openingHook }}</p>
            </div>
            <div class="fx-lib-golden__card">
              <span class="fx-lib-golden__label">第一章目标</span>
              <p>{{ reader.goldenThreeChapters.chapter1Goal }}</p>
            </div>
            <div class="fx-lib-golden__card">
              <span class="fx-lib-golden__label">第二章目标</span>
              <p>{{ reader.goldenThreeChapters.chapter2Goal }}</p>
            </div>
            <div class="fx-lib-golden__card">
              <span class="fx-lib-golden__label">第三章目标</span>
              <p>{{ reader.goldenThreeChapters.chapter3Goal }}</p>
            </div>
          </div>
          <div class="fx-lib-note">
            <span class="fx-lib-golden__label">节奏曲线</span>
            <p>{{ reader.goldenThreeChapters.pacingCurve }}</p>
          </div>
        </section>

        <!-- 文风 DNA -->
        <section class="fx-lib-blueprint__section">
          <h3 class="fx-lib-block__title">文风 DNA</h3>
          <div class="fx-lib-dna">
            <div class="fx-lib-dna__row">
              <span class="fx-lib-dna__label">视角</span>
              <span>{{ reader.styleDna.pov }}</span>
            </div>
            <div class="fx-lib-dna__row">
              <span class="fx-lib-dna__label">句式节奏</span>
              <span>{{ reader.styleDna.sentenceRhythm }}</span>
            </div>
            <div class="fx-lib-dna__row">
              <span class="fx-lib-dna__label">对话占比</span>
              <span>{{ reader.styleDna.dialogueRatio }}</span>
            </div>
            <div class="fx-lib-dna__row">
              <span class="fx-lib-dna__label">情绪基调</span>
              <span>{{ reader.styleDna.emotionalTone }}</span>
            </div>
          </div>
          <div v-if="reader.styleDna.signatureTechniques.length > 0" class="fx-lib-chip-group">
            <span class="fx-lib-label">标志性手法</span>
            <div class="fx-lib-badges">
              <n-tag
                v-for="technique in reader.styleDna.signatureTechniques"
                :key="technique"
                size="small"
                round
                :bordered="false"
                type="success"
              >
                {{ technique }}
              </n-tag>
            </div>
          </div>
          <div v-if="reader.styleDna.forbiddenCliches.length > 0" class="fx-lib-chip-group">
            <span class="fx-lib-label">
              <n-icon size="12"><warning-outline /></n-icon>
              禁用套话
            </span>
            <div class="fx-lib-badges">
              <n-tag
                v-for="cliche in reader.styleDna.forbiddenCliches"
                :key="cliche"
                size="small"
                round
                :bordered="false"
                type="warning"
              >
                {{ cliche }}
              </n-tag>
            </div>
          </div>
        </section>

        <!-- 冲突公式 -->
        <section class="fx-lib-blueprint__section">
          <h3 class="fx-lib-block__title">冲突循环公式</h3>
          <div class="fx-lib-conflict">
            <div class="fx-lib-conflict__row">
              <span class="fx-lib-dna__label">核心闭环</span>
              <span>{{ reader.conflictPattern.coreLoop }}</span>
            </div>
            <div class="fx-lib-conflict__row">
              <span class="fx-lib-dna__label">钩子密度</span>
              <span>{{ reader.conflictPattern.hookDensity }}</span>
            </div>
            <div class="fx-lib-conflict__row">
              <span class="fx-lib-dna__label">爽点兑现</span>
              <span>{{ reader.conflictPattern.payoffStyle }}</span>
            </div>
            <div class="fx-lib-conflict__row">
              <span class="fx-lib-dna__label">章末公式</span>
              <span>{{ reader.conflictPattern.cliffhangerFormula }}</span>
            </div>
          </div>
        </section>

        <!-- 人物原型 -->
        <section v-if="reader.characterArchetypes.length > 0" class="fx-lib-blueprint__section">
          <h3 class="fx-lib-block__title">人物原型（功能位抽象）</h3>
          <div class="fx-lib-archetypes">
            <div
              v-for="(archetype, index) in reader.characterArchetypes"
              :key="`archetype-${index}`"
              class="fx-lib-archetype"
            >
              <div class="fx-lib-archetype__head">
                <n-tag size="tiny" round :bordered="false" type="info">
                  {{ archetype.roleType }}
                </n-tag>
              </div>
              <p class="fx-lib-archetype__traits">{{ archetype.traits }}</p>
              <p class="fx-lib-archetype__dynamic">
                与主角张力：{{ archetype.dynamicWithProtagonist }}
              </p>
            </div>
          </div>
        </section>

        <!-- 在线精调 -->
        <section class="fx-lib-blueprint__section">
          <h3 class="fx-lib-block__title">人工精调（保存后立即生效）</h3>
          <div class="fx-form-grid">
            <label class="fx-lib-field fx-form-grid--full">
              <span class="fx-lib-label">蓝图标题</span>
              <n-input v-model:value="titleDraft" size="small" :maxlength="200" />
            </label>
            <label class="fx-lib-field fx-form-grid--full">
              <span class="fx-lib-label">摘要</span>
              <n-input
                v-model:value="summaryDraft"
                type="textarea"
                size="small"
                :autosize="{ minRows: 2, maxRows: 5 }"
                :maxlength="5000"
              />
            </label>
            <label class="fx-lib-field fx-form-grid--full">
              <span class="fx-lib-label">核心风格指令 promptDirective</span>
              <n-input
                v-model:value="promptDirectiveDraft"
                type="textarea"
                size="small"
                :autosize="{ minRows: 6, maxRows: 14 }"
                :maxlength="REFERENCE_PROMPT_DIRECTIVE_MAX_LENGTH"
                show-count
                placeholder="浓缩的节奏与文风指令，将直接进入章内 AI 与批量流水线上下文"
              />
            </label>
          </div>
          <p class="fx-form-hint">
            当前蓝图正文约 {{ formatWordCount(promptDirectiveDraft.length) }}，上限
            {{ REFERENCE_PROMPT_DIRECTIVE_MAX_LENGTH }} 字；请只沉淀规律，避免写入原著专有名词或桥段。
          </p>
        </section>
      </div>

      <template #footer>
        <div class="fx-lib-drawer-footer">
          <n-button
            v-if="blueprint !== null"
            size="small"
            quaternary
            type="error"
            :loading="store.deletingBlueprintId === blueprint.id"
            @click="emit('delete', blueprint.id)"
          >
            <template #icon>
              <n-icon><trash-outline /></n-icon>
            </template>
            删除蓝图
          </n-button>
          <div class="fx-inline" style="gap: 8px; margin-left: auto">
            <n-button size="small" :disabled="store.blueprintSaving" @click="close">关闭</n-button>
            <n-button size="small" secondary :disabled="blueprint === null" @click="openBind">
              <template #icon>
                <n-icon><link-outline /></n-icon>
              </template>
              应用到作品
            </n-button>
            <n-button
              size="small"
              type="primary"
              :disabled="!dirty"
              :loading="store.blueprintSaving"
              @click="save"
            >
              <template #icon>
                <n-icon><save-outline /></n-icon>
              </template>
              保存精调
            </n-button>
          </div>
        </div>
      </template>
    </n-drawer-content>
  </n-drawer>

  <n-modal
      v-model:show="bindVisible"
      preset="card"
      title="应用到作品"
      style="width: 460px; max-width: 92vw"
      :bordered="false"
    >
      <n-spin :show="store.blueprintSaving">
        <p class="fx-muted" style="margin-top: 0">
          绑定后，该作品在章内 AI 写作与批量流水线中都会自动注入本蓝图的节奏、文风与原创护栏。
        </p>
        <n-select
          v-model:value="bindBookId"
          size="small"
          filterable
          :options="bindOptions"
          placeholder="选择目标作品"
        />
        <div v-if="bindOptions.length === 0" class="fx-form-hint" style="margin-top: 8px">
          书架还没有活跃作品，请先在「书架」创建一本。
        </div>
        <div v-if="bindError !== null" class="fx-error-text" style="margin-top: 8px">
          {{ bindError }}
        </div>
      </n-spin>
      <template #footer>
        <div class="fx-modal-footer">
          <n-button size="small" @click="bindVisible = false">取消</n-button>
          <n-button
            size="small"
            type="primary"
            :loading="store.blueprintSaving"
            :disabled="bindOptions.length === 0"
            @click="confirmBind"
          >
            确认绑定
          </n-button>
        </div>
      </template>
  </n-modal>
</template>
