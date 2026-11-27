<script setup lang="ts">
import {
  STORY_LEDGER_ENTRY_TYPES,
  STORY_LEDGER_ENTRY_TYPE_LABELS,
  STORY_LEDGER_STATUSES,
  STORY_LEDGER_STATUS_LABELS,
  createStoryLedgerEntrySchema,
  isActiveStoryLedgerStatus,
  updateStoryLedgerEntrySchema,
  type SemanticMemorySearchHit,
  type StoryLedgerEntryDto,
  type StoryLedgerEntryType,
  type StoryLedgerStatus,
} from '@fanxiaoshuo/shared';
import {
  NAlert,
  NButton,
  NIcon,
  NInput,
  NModal,
  NProgress,
  NSelect,
  NSpin,
  NTag,
  useDialog,
  useMessage,
} from 'naive-ui';
import {
  AddOutline,
  CreateOutline,
  FlashOutline,
  RefreshOutline,
  SearchOutline,
  SettingsOutline,
  SparklesOutline,
  TrashOutline,
} from '@vicons/ionicons5';
import { computed, reactive, ref } from 'vue';
import { useRouter } from 'vue-router';
import { useBookWorkspaceStore } from '@/stores/book-workspace';
import { useMemoryStore } from '@/stores/memory';
import { formatDateTime, formatInteger } from '@/utils/format';

/**
 * 写作工作区「账本记忆」面板（Change 8）。
 *
 * 上半区：pgvector 语义索引覆盖率 + 一键重建 + 混合语义检索调试台；
 * 下半区：人物状态 / 伏笔线索 / 世界事件账本的筛选、CRUD 与「从当前章 AI 校准」。
 */
const memory = useMemoryStore();
const workspace = useBookWorkspaceStore();
const router = useRouter();
const message = useMessage();
const dialog = useDialog();

const searchQuery = ref('');
const entryModalVisible = ref(false);
const editingEntry = ref<StoryLedgerEntryDto | null>(null);

interface EntryForm {
  entryType: StoryLedgerEntryType;
  entityName: string;
  status: StoryLedgerStatus;
  summary: string;
  evidence: string;
}

const entryForm = reactive<EntryForm>({
  entryType: 'character_state',
  entityName: '',
  status: 'active',
  summary: '',
  evidence: '',
});

const bookId = computed(() => memory.bookId ?? workspace.bookId);
const chapterId = computed(() => workspace.currentChapterId);

const status = computed(() => memory.status);

const HIT_KIND_LABELS: Record<SemanticMemorySearchHit['kind'], string> = {
  card: '设定卡',
  summary: '章节摘要',
  ledger: '账本条目',
};

const MATCHED_BY_META: Record<
  SemanticMemorySearchHit['matchedBy'],
  { label: string; type: 'success' | 'info' | 'default' }
> = {
  hybrid: { label: '混合召回', type: 'info' },
  semantic: { label: '语义向量', type: 'success' },
  keyword: { label: '关键词', type: 'default' },
};

const statusOptions = computed(() =>
  STORY_LEDGER_STATUSES.map((value) => ({
    label: STORY_LEDGER_STATUS_LABELS[value],
    value,
  })),
);

const formTypeOptions = STORY_LEDGER_ENTRY_TYPES.map((type) => ({
  label: STORY_LEDGER_ENTRY_TYPE_LABELS[type],
  value: type,
}));

const embeddingModelLabel = computed(() => {
  const current = status.value;
  if (current === null) {
    return '尚未读取索引状态';
  }
  return current.embeddingModelConfigured && current.embeddingModelRef !== null
    ? current.embeddingModelRef
    : null;
});

const reconcileDisabledReason = computed(() => {
  if (chapterId.value === null) {
    return '请先在左侧目录打开一个章节，再执行 AI 校准';
  }
  return null;
});

function statusTagType(status: StoryLedgerStatus): 'success' | 'info' | 'warning' | 'default' {
  switch (status) {
    case 'active':
      return 'success';
    case 'planted':
      return 'info';
    case 'progressed':
      return 'warning';
    case 'resolved':
      return 'success';
    case 'abandoned':
    default:
      return 'default';
  }
}

function entryTypeTagType(type: StoryLedgerEntryType): 'success' | 'info' | 'warning' {
  switch (type) {
    case 'character_state':
      return 'success';
    case 'foreshadowing':
      return 'warning';
    default:
      return 'info';
  }
}

function formatScore(score: number): string {
  return score.toFixed(2);
}

function formatSemanticScore(score: number | null): string {
  return score === null ? '—' : `${Math.round(score * 100)}%`;
}

function errorIssues(issues: { path: PropertyKey[]; message: string }[]): string {
  return issues
    .map((issue) => `${issue.path.map(String).join('.') || '字段'}：${issue.message}`)
    .join('；');
}

async function refreshAll(): Promise<void> {
  const id = bookId.value;
  if (id === null) {
    return;
  }
  await memory.loadAll(id);
}

async function handleReindex(force: boolean): Promise<void> {
  const id = bookId.value;
  if (id === null) {
    return;
  }
  const result = await memory.reindex(id, { force });
  if (result !== null) {
    message.success(
      `语义索引已重建：设定卡 ${formatInteger(result.indexedCards)} 张 · 摘要 ${formatInteger(result.indexedSummaries)} 条 · ${formatInteger(result.dimensions)} 维 · 约 ${result.latencyMs} ms`,
    );
  } else if (memory.reindexError !== null) {
    message.error(memory.reindexError);
  }
}

async function handleSearch(): Promise<void> {
  const id = bookId.value;
  if (id === null) {
    return;
  }
  const result = await memory.search(id, searchQuery.value, 8);
  if (result === null && memory.searchError !== null) {
    message.warning(memory.searchError);
  }
}

function openCreate(): void {
  editingEntry.value = null;
  entryForm.entryType = 'character_state';
  entryForm.entityName = '';
  entryForm.status = 'active';
  entryForm.summary = '';
  entryForm.evidence = '';
  memory.entryError = null;
  entryModalVisible.value = true;
}

function openEdit(entry: StoryLedgerEntryDto): void {
  editingEntry.value = entry;
  entryForm.entryType = entry.entryType;
  entryForm.entityName = entry.entityName;
  entryForm.status = entry.status;
  entryForm.summary = entry.summary;
  entryForm.evidence = entry.evidence;
  memory.entryError = null;
  entryModalVisible.value = true;
}

async function submitEntry(): Promise<void> {
  const id = bookId.value;
  if (id === null) {
    return;
  }
  const current = editingEntry.value;
  if (current === null) {
    const parsed = createStoryLedgerEntrySchema.safeParse({
      entryType: entryForm.entryType,
      entityName: entryForm.entityName.trim(),
      status: entryForm.status,
      summary: entryForm.summary.trim(),
      evidence: entryForm.evidence.trim(),
    });
    if (!parsed.success) {
      memory.entryError = errorIssues(parsed.error.issues);
      return;
    }
    const saved = await memory.saveEntry(id, parsed.data);
    if (saved !== null) {
      message.success('账本条目已保存');
      entryModalVisible.value = false;
    }
    return;
  }

  const parsed = updateStoryLedgerEntrySchema.safeParse({
    status: entryForm.status,
    summary: entryForm.summary.trim(),
    evidence: entryForm.evidence.trim(),
  });
  if (!parsed.success) {
    memory.entryError = errorIssues(parsed.error.issues);
    return;
  }
  const updated = await memory.updateEntry(id, current.id, parsed.data);
  if (updated !== null) {
    message.success('账本条目已更新');
    entryModalVisible.value = false;
  }
}

function confirmDelete(entry: StoryLedgerEntryDto): void {
  const id = bookId.value;
  if (id === null) {
    return;
  }
  dialog.warning({
    title: '删除账本条目',
    content: `确认删除「${entry.entityName}」（${STORY_LEDGER_ENTRY_TYPE_LABELS[entry.entryType]}）？删除后不再注入后续章节上下文。`,
    positiveText: '确认删除',
    negativeText: '取消',
    onPositiveClick: async () => {
      const ok = await memory.deleteEntry(id, entry.id);
      if (ok) {
        message.success('账本条目已删除');
      } else if (memory.entryError !== null) {
        message.error(memory.entryError);
      }
    },
  });
}

async function handleReconcile(): Promise<void> {
  const id = bookId.value;
  const chapter = chapterId.value;
  if (id === null || chapter === null) {
    return;
  }
  const result = await memory.reconcileChapter(id, chapter, { save: true });
  if (result !== null) {
    message.success(
      result.upsertedCount > 0
        ? `AI 已校准 ${formatInteger(result.upsertedCount)} 条账本条目`
        : '本章未检测到新的人物状态或伏笔变化',
    );
  } else if (memory.reconcileErrorCode === 'AGENT_ROLE_UNBOUND') {
    // 记忆管家未绑定模型：错误提示已就地引导，避免额外弹窗打扰
  } else if (memory.reconcileError !== null) {
    message.error(memory.reconcileError);
  }
}

function goModels(): void {
  void router.push('/models');
}

function openChapter(entry: StoryLedgerEntryDto): void {
  if (entry.lastChapterId === null) {
    return;
  }
  void router.push(`/books/${bookId.value ?? ''}/${entry.lastChapterId}`);
}
</script>

<template>
  <section class="fx-assistant__section fx-ledger">
    <div class="fx-assistant__section-head">
      <div class="fx-assistant__section-title">
        <n-icon size="13"><sparkles-outline /></n-icon>
        账本与记忆
      </div>
      <div class="fx-assistant__inline-badges">
        <n-tag size="tiny" :bordered="false" type="info">
          账本 {{ formatInteger(memory.ledgerTotal) }} 条
        </n-tag>
        <n-tag size="tiny" :bordered="false">
          待跟进 {{ formatInteger(memory.activeLedgerCount) }}
        </n-tag>
      </div>
    </div>

    <div v-if="bookId === null" class="fx-assistant__empty">
      请先选择一本作品，再查看账本与语义记忆索引。
    </div>

    <template v-else>
      <n-spin :show="memory.loading">
        <!-- 语义记忆索引与检索 -->
        <article class="fx-ledger__card">
          <header class="fx-ledger__card-head">
            <div>
              <div class="fx-ledger__card-title">语义记忆索引</div>
              <div class="fx-ledger__card-sub">设定卡与章节摘要的 pgvector 向量覆盖率</div>
            </div>
            <n-button
              size="tiny"
              quaternary
              :loading="memory.reindexing"
              @click="handleReindex(false)"
            >
              <template #icon>
                <n-icon><refresh-outline /></n-icon>
              </template>
              补齐索引
            </n-button>
          </header>

          <div v-if="embeddingModelLabel === null" class="fx-ledger__notice">
            <span>未配置语义向量模型，语义召回已降级为关键词匹配。</span>
            <n-button size="tiny" secondary type="primary" @click="goModels">
              <template #icon>
                <n-icon><settings-outline /></n-icon>
              </template>
              前往 /models
            </n-button>
          </div>
          <div v-else class="fx-ledger__notice fx-ledger__notice--ok">
            <span>当前向量模型：<code class="fx-mono">{{ embeddingModelLabel }}</code></span>
          </div>

          <div class="fx-ledger__coverage">
            <div class="fx-ledger__coverage-row">
              <span class="fx-ledger__coverage-label">设定卡</span>
              <n-progress
                type="line"
                :percentage="memory.cardCoveragePercent"
                :height="5"
                :show-indicator="false"
                :status="memory.cardCoveragePercent >= 100 ? 'success' : 'default'"
              />
              <span class="fx-ledger__coverage-value fx-mono">
                {{ formatInteger(status?.embeddedCards ?? 0) }} /
                {{ formatInteger(status?.totalCards ?? 0) }}
              </span>
            </div>
            <div class="fx-ledger__coverage-row">
              <span class="fx-ledger__coverage-label">章节摘要</span>
              <n-progress
                type="line"
                :percentage="memory.summaryCoveragePercent"
                :height="5"
                :show-indicator="false"
                :status="memory.summaryCoveragePercent >= 100 ? 'success' : 'default'"
              />
              <span class="fx-ledger__coverage-value fx-mono">
                {{ formatInteger(status?.embeddedSummaries ?? 0) }} /
                {{ formatInteger(status?.totalSummaries ?? 0) }}
              </span>
            </div>
          </div>

          <div class="fx-ledger__search">
            <n-input
              v-model:value="searchQuery"
              size="small"
              placeholder="语义检索测试：例如「灯塔下消失的第二艘船」"
              :maxlength="500"
              @keyup.enter="handleSearch"
            />
            <n-button
              size="small"
              type="primary"
              secondary
              :loading="memory.searching"
              @click="handleSearch"
            >
              <template #icon>
                <n-icon><search-outline /></n-icon>
              </template>
              检索
            </n-button>
          </div>

          <div v-if="memory.searchResult !== null" class="fx-ledger__hits">
            <div class="fx-ledger__hits-meta">
              <span>
                {{ memory.searchResult.hits.length }} 条命中 ·
                {{
                  memory.searchResult.usedSemanticSearch
                    ? '已启用向量召回'
                    : '未使用向量（关键词降级）'
                }}
              </span>
              <span v-if="memory.searchResult.embeddingModelRef !== null" class="fx-mono">
                {{ memory.searchResult.embeddingModelRef }}
              </span>
            </div>
            <div v-if="memory.searchResult.hits.length === 0" class="fx-assistant__empty">
              没有匹配的设定卡、摘要或账本条目。
            </div>
            <div
              v-for="hit in memory.searchResult.hits"
              :key="`${hit.kind}-${hit.id}`"
              class="fx-ledger__hit"
            >
              <div class="fx-ledger__hit-head">
                <n-tag size="tiny" :bordered="false" type="info">
                  {{ HIT_KIND_LABELS[hit.kind] }}
                </n-tag>
                <span class="fx-ledger__hit-title">{{ hit.title }}</span>
                <n-tag
                  size="tiny"
                  round
                  :bordered="false"
                  :type="MATCHED_BY_META[hit.matchedBy].type"
                >
                  {{ MATCHED_BY_META[hit.matchedBy].label }}
                </n-tag>
                <span class="fx-tertiary fx-mono" style="font-size: 10.5px">
                  得分 {{ formatScore(hit.score) }} · 相似度 {{ formatSemanticScore(hit.semanticScore) }}
                </span>
              </div>
              <div v-if="hit.snippet.length > 0" class="fx-ledger__hit-snippet">{{ hit.snippet }}</div>
            </div>
          </div>

          <n-alert v-if="memory.reindexError !== null" type="error" :bordered="false">
            {{ memory.reindexError }}
          </n-alert>
          <n-alert v-else-if="memory.searchError !== null" type="warning" :bordered="false">
            {{ memory.searchError }}
          </n-alert>
          <n-alert v-else-if="memory.statusError !== null" type="warning" :bordered="false">
            {{ memory.statusError }}
          </n-alert>
        </article>

        <!-- 人物状态与伏笔账本 -->
        <article class="fx-ledger__card">
          <header class="fx-ledger__card-head">
            <div>
              <div class="fx-ledger__card-title">人物状态与伏笔账本</div>
              <div class="fx-ledger__card-sub">
                活跃条目会自动注入章内上下文，AI 校准按幂等 upsert 更新
              </div>
            </div>
            <n-button size="tiny" type="primary" secondary @click="openCreate">
              <template #icon>
                <n-icon><add-outline /></n-icon>
              </template>
              新增条目
            </n-button>
          </header>

          <div class="fx-ledger__filters">
            <div class="fx-ledger__type-chips" role="group" aria-label="按类型筛选">
              <button
                type="button"
                class="fx-ledger__chip"
                :class="{ 'is-active': memory.entryTypeFilter === null }"
                @click="memory.entryTypeFilter = null"
              >
                全部
              </button>
              <button
                v-for="type in STORY_LEDGER_ENTRY_TYPES"
                :key="type"
                type="button"
                class="fx-ledger__chip"
                :class="{ 'is-active': memory.entryTypeFilter === type }"
                @click="memory.entryTypeFilter = type"
              >
                {{ STORY_LEDGER_ENTRY_TYPE_LABELS[type] }}
                <span class="fx-ledger__chip-count">{{ memory.entryTypeCounts[type] }}</span>
              </button>
            </div>
            <div class="fx-ledger__filter-row">
              <n-select
                v-model:value="memory.statusFilter"
                size="small"
                clearable
                placeholder="全部状态"
                :options="statusOptions"
                style="width: 118px"
              />
              <n-input
                v-model:value="memory.keyword"
                size="small"
                clearable
                placeholder="搜索名称 / 摘要"
                style="flex: 1"
              />
            </div>
          </div>

          <n-alert v-if="memory.entryError !== null" type="error" :bordered="false">
            {{ memory.entryError }}
          </n-alert>
          <n-alert v-else-if="memory.ledgerError !== null" type="error" :bordered="false">
            {{ memory.ledgerError }}
          </n-alert>

          <div v-if="memory.visibleLedgerEntries.length === 0" class="fx-assistant__empty">
            {{
              memory.ledgerEntries.length === 0
                ? '还没有账本条目。点击「新增条目」记录人物状态或伏笔，或在章节写完后用 AI 校准自动生成。'
                : '当前筛选条件下没有条目，试试切换类型或清空关键字。'
            }}
          </div>

          <div v-else class="fx-ledger__entries">
            <div
              v-for="entry in memory.visibleLedgerEntries"
              :key="entry.id"
              class="fx-ledger__entry"
            >
              <div class="fx-ledger__entry-head">
                <n-tag size="tiny" :bordered="false" :type="entryTypeTagType(entry.entryType)">
                  {{ STORY_LEDGER_ENTRY_TYPE_LABELS[entry.entryType] }}
                </n-tag>
                <span class="fx-ledger__entry-name">{{ entry.entityName }}</span>
                <n-tag
                  size="tiny"
                  round
                  :bordered="false"
                  :type="statusTagType(entry.status)"
                >
                  {{ STORY_LEDGER_STATUS_LABELS[entry.status] }}
                </n-tag>
                <n-tag
                  v-if="isActiveStoryLedgerStatus(entry.status)"
                  size="tiny"
                  round
                  :bordered="false"
                  type="default"
                >
                  注入中
                </n-tag>
                <n-tag v-if="entry.source === 'ai'" size="tiny" round :bordered="false" type="info">
                  AI 校准
                </n-tag>
                <div class="fx-ledger__entry-actions">
                  <n-button size="tiny" text type="primary" @click="openEdit(entry)">
                    <template #icon>
                      <n-icon><create-outline /></n-icon>
                    </template>
                    编辑
                  </n-button>
                  <n-button
                    size="tiny"
                    text
                    type="error"
                    :loading="memory.deletingEntryId === entry.id"
                    @click="confirmDelete(entry)"
                  >
                    <template #icon>
                      <n-icon><trash-outline /></n-icon>
                    </template>
                    删除
                  </n-button>
                </div>
              </div>

              <div v-if="entry.summary.length > 0" class="fx-ledger__entry-summary">
                {{ entry.summary }}
              </div>
              <div v-if="entry.evidence.length > 0" class="fx-ledger__entry-evidence">
                证据：{{ entry.evidence }}
              </div>
              <div class="fx-ledger__entry-foot">
                <button
                  v-if="entry.lastChapterId !== null"
                  type="button"
                  class="fx-ledger__entry-chapter"
                  @click="openChapter(entry)"
                >
                  最近出场：{{ entry.lastChapterTitle.length > 0 ? entry.lastChapterTitle : '未命名章节' }}
                </button>
                <span v-else class="fx-tertiary">尚未关联章节</span>
                <span class="fx-tertiary">更新 {{ formatDateTime(entry.updatedAt) }}</span>
              </div>
            </div>
          </div>

          <div class="fx-ledger__reconcile">
            <n-button
              size="small"
              type="primary"
              :loading="memory.reconciling"
              :disabled="reconcileDisabledReason !== null"
              @click="handleReconcile"
            >
              <template #icon>
                <n-icon><flash-outline /></n-icon>
              </template>
              从当前章 AI 校准账本
            </n-button>
            <span class="fx-tertiary" style="font-size: 11px">
              {{ reconcileDisabledReason ?? '由记忆管家（lorekeeper）读取本章正文，幂等更新人物状态与伏笔推进。' }}
            </span>
          </div>

          <div v-if="memory.lastReconcile !== null" class="fx-assistant__hint">
            上次校准更新 {{ formatInteger(memory.lastReconcile.upsertedCount) }} 条 ·
            模型 <code class="fx-mono">{{ memory.lastReconcile.modelRef }}</code> ·
            输入 {{ formatInteger(memory.lastReconcile.usage.inputTokens) }} tokens
          </div>

          <n-alert
            v-if="memory.reconcileErrorCode === 'AGENT_ROLE_UNBOUND'"
            type="warning"
            :bordered="false"
          >
            <div class="fx-assistant__alert-row">
              <span>记忆管家（lorekeeper）尚未绑定模型，无法执行 AI 校准。</span>
              <n-button size="tiny" type="primary" secondary @click="goModels">
                <template #icon>
                  <n-icon><settings-outline /></n-icon>
                </template>
                前往模型配置
              </n-button>
            </div>
          </n-alert>
          <n-alert v-else-if="memory.reconcileError !== null" type="error" :bordered="false">
            {{ memory.reconcileError }}
          </n-alert>
        </article>
      </n-spin>

      <div class="fx-assistant__actions">
        <n-button size="tiny" quaternary :loading="memory.loading" @click="refreshAll">
          <template #icon>
            <n-icon><refresh-outline /></n-icon>
          </template>
          刷新账本与索引
        </n-button>
        <n-button size="tiny" quaternary :loading="memory.reindexing" @click="handleReindex(true)">
          强制全量重建索引
        </n-button>
      </div>
    </template>

    <n-modal
      v-model:show="entryModalVisible"
      preset="card"
      :title="editingEntry === null ? '新增账本条目' : '编辑账本条目'"
      style="width: 560px; max-width: calc(100vw - 32px)"
      :bordered="false"
    >
      <div class="fx-stack" style="gap: 10px">
        <label class="fx-assistant__field">
          <span class="fx-assistant__label">条目类型</span>
          <n-select
            v-model:value="entryForm.entryType"
            size="small"
            :options="formTypeOptions"
            :disabled="editingEntry !== null"
          />
        </label>
        <label class="fx-assistant__field">
          <span class="fx-assistant__label">实体名称（人物 / 伏笔 / 事件）</span>
          <n-input
            v-model:value="entryForm.entityName"
            size="small"
            :maxlength="120"
            :disabled="editingEntry !== null"
            placeholder="例如：沈照夜 / 锈蚀铜牌 / 夜灯城易主"
          />
        </label>
        <label class="fx-assistant__field">
          <span class="fx-assistant__label">状态</span>
          <n-select v-model:value="entryForm.status" size="small" :options="statusOptions" />
        </label>
        <label class="fx-assistant__field">
          <span class="fx-assistant__label">当前状态摘要</span>
          <n-input
            v-model:value="entryForm.summary"
            type="textarea"
            size="small"
            :maxlength="1000"
            :autosize="{ minRows: 3, maxRows: 6 }"
            placeholder="当前处境、立场、能力或伏笔推进到什么阶段。"
          />
        </label>
        <label class="fx-assistant__field">
          <span class="fx-assistant__label">正文证据摘录</span>
          <n-input
            v-model:value="entryForm.evidence"
            type="textarea"
            size="small"
            :maxlength="600"
            :autosize="{ minRows: 2, maxRows: 5 }"
            placeholder="可选：支撑该状态的原句摘录。"
          />
        </label>
        <n-alert v-if="memory.entryError !== null" type="error" :bordered="false">
          {{ memory.entryError }}
        </n-alert>
      </div>

      <template #footer>
        <div class="fx-modal-footer">
          <n-button size="small" :disabled="memory.savingEntry" @click="entryModalVisible = false">
            取消
          </n-button>
          <n-button size="small" type="primary" :loading="memory.savingEntry" @click="submitEntry">
            {{ editingEntry === null ? '保存条目' : '保存修改' }}
          </n-button>
        </div>
      </template>
    </n-modal>
  </section>
</template>
