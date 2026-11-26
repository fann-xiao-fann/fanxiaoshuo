<script setup lang="ts">
import {
  AGENT_ROLES,
  AGENT_ROLE_LABELS,
  DEFAULT_REFERENCE_DECONSTRUCT_CHAPTERS,
  MAX_REFERENCE_DECONSTRUCT_CHAPTERS,
  agentRoleSchema,
  type AgentRole,
  type DeconstructReferenceBookInputPayload,
  type ReferenceBlueprintDto,
  type ReferenceBookDetail,
} from '@fanxiaoshuo/shared';
import {
  NAlert,
  NButton,
  NCheckbox,
  NIcon,
  NInput,
  NModal,
  NSelect,
  NSpin,
  useMessage,
} from 'naive-ui';
import { HardwareChipOutline, SparklesOutline } from '@vicons/ionicons5';
import { computed, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { useLibraryStore } from '@/stores/library';

/**
 * AI 拆书弹窗：选择样章、执行角色与额外关注点。
 *
 * 默认取样前 3 章与 `showrunner` 角色；服务端会先校验角色模型绑定，
 * 未绑定时返回 `409 AGENT_ROLE_UNBOUND`，这里引导用户去 `/models` 配置。
 */

const props = defineProps<{
  show: boolean;
  book: ReferenceBookDetail | null;
}>();

const emit = defineEmits<{
  'update:show': [value: boolean];
  deconstructed: [blueprint: ReferenceBlueprintDto];
}>();

const store = useLibraryStore();
const router = useRouter();
const message = useMessage();

const selectedIndices = ref<number[]>([]);
const role = ref<AgentRole>('showrunner');
const titleOverride = ref('');
const focusNote = ref('');
const formError = ref<string | null>(null);

const roleOptions = AGENT_ROLES.map((item) => ({
  label: AGENT_ROLE_LABELS[item],
  value: item,
}));

const roleModel = computed<string>({
  get: () => role.value,
  set: (value) => {
    const parsed = agentRoleSchema.safeParse(value);
    if (parsed.success) {
      role.value = parsed.data;
    }
  },
});

const chapters = computed(() => props.book?.chapters ?? []);

function defaultIndices(): number[] {
  return chapters.value
    .slice(0, Math.min(DEFAULT_REFERENCE_DECONSTRUCT_CHAPTERS, MAX_REFERENCE_DECONSTRUCT_CHAPTERS))
    .map((chapter) => chapter.chapterIndex);
}

function reset(): void {
  selectedIndices.value = defaultIndices();
  role.value = 'showrunner';
  titleOverride.value = '';
  focusNote.value = '';
  formError.value = null;
  store.clearError();
}

watch(
  () => props.show,
  (visible) => {
    if (visible) {
      reset();
    }
  },
);

function toggleChapter(index: number, checked: boolean): void {
  if (!checked) {
    selectedIndices.value = selectedIndices.value.filter((item) => item !== index);
    return;
  }
  if (selectedIndices.value.includes(index)) {
    return;
  }
  if (selectedIndices.value.length >= MAX_REFERENCE_DECONSTRUCT_CHAPTERS) {
    formError.value = `最多选择 ${MAX_REFERENCE_DECONSTRUCT_CHAPTERS} 章作为拆书样本。`;
    return;
  }
  selectedIndices.value = [...selectedIndices.value, index].sort((left, right) => left - right);
  formError.value = null;
}

function close(): void {
  emit('update:show', false);
}

function goToModels(): void {
  close();
  void router.push('/models');
}

async function submit(): Promise<void> {
  if (props.book === null) {
    formError.value = '请先选择一本参考书。';
    return;
  }
  if (chapters.value.length === 0) {
    formError.value = '这本书还没有样章，无法拆书。';
    return;
  }
  if (selectedIndices.value.length === 0) {
    formError.value = '请至少选择一章作为拆书样本。';
    return;
  }

  const payload: DeconstructReferenceBookInputPayload = {
    role: role.value,
    chapterIndices: selectedIndices.value,
    ...(titleOverride.value.trim().length > 0 ? { title: titleOverride.value.trim() } : {}),
    ...(focusNote.value.trim().length > 0 ? { focusNote: focusNote.value.trim() } : {}),
  };

  const blueprint = await store.deconstructActiveBook(payload);
  if (blueprint === null) {
    formError.value = store.error ?? 'AI 拆书失败，请稍后重试。';
    return;
  }
  message.success(`已生成蓝图《${blueprint.title}》`);
  emit('deconstructed', blueprint);
  close();
}
</script>

<template>
  <n-modal
    :show="show"
    preset="card"
    title="AI 拆书 · 提炼可复用的风格蓝图"
    style="width: 640px; max-width: 94vw"
    :bordered="false"
    :mask-closable="!store.deconstructing"
    @update:show="(value: boolean) => emit('update:show', value)"
  >
    <div class="fx-lib-deconstruct">
      <div class="fx-lib-deconstruct__book">
        <span class="fx-tertiary" style="font-size: 11px">目标参考书</span>
        <strong>{{ book?.title ?? '未选择' }}</strong>
      </div>

      <div class="fx-form-grid">
        <label class="fx-lib-field">
          <span class="fx-lib-label">执行角色</span>
          <n-select v-model:value="roleModel" size="small" :options="roleOptions" />
        </label>
        <label class="fx-lib-field">
          <span class="fx-lib-label">蓝图标题（留空自动生成）</span>
          <n-input v-model:value="titleOverride" size="small" :maxlength="200" placeholder="自动使用书名 + 风格拆解" />
        </label>
      </div>

      <div class="fx-lib-deconstruct__chapters">
        <div class="fx-lib-block__head">
          <span class="fx-lib-block__title">拆书样章</span>
          <span class="fx-tertiary" style="font-size: 11px">
            已选 {{ selectedIndices.length }} / 上限 {{ MAX_REFERENCE_DECONSTRUCT_CHAPTERS }} 章
          </span>
        </div>
        <div v-if="chapters.length === 0" class="fx-empty">这本书还没有样章。</div>
        <div v-else class="fx-lib-deconstruct__chapter-list">
          <label
            v-for="chapter in chapters"
            :key="chapter.id"
            class="fx-lib-deconstruct__chapter"
            :class="{ 'is-selected': selectedIndices.includes(chapter.chapterIndex) }"
          >
            <n-checkbox
              :checked="selectedIndices.includes(chapter.chapterIndex)"
              @update:checked="(checked: boolean) => toggleChapter(chapter.chapterIndex, checked)"
            />
            <span class="fx-lib-deconstruct__chapter-title">
              第 {{ chapter.chapterIndex + 1 }} 章 · {{ chapter.title }}
            </span>
          </label>
        </div>
        <p class="fx-form-hint">
          默认取前 {{ DEFAULT_REFERENCE_DECONSTRUCT_CHAPTERS }} 章；拆书只提炼节奏、文风与冲突公式，
          不会逐句照搬原文。
        </p>
      </div>

      <label class="fx-lib-field">
        <span class="fx-lib-label">额外关注点（可选）</span>
        <n-input
          v-model:value="focusNote"
          type="textarea"
          size="small"
          :autosize="{ minRows: 2, maxRows: 5 }"
          :maxlength="1000"
          placeholder="例如：重点分析章末钩子与爽点兑现节奏"
        />
      </label>

      <n-alert
        v-if="formError !== null"
        type="error"
        :bordered="false"
        closable
        style="margin-top: 12px"
        @close="formError = null"
      >
        <div class="fx-inline" style="justify-content: space-between; gap: 12px">
          <span>{{ formError }}</span>
          <n-button v-if="store.needsModelSetup" size="tiny" type="primary" @click="goToModels">
            <template #icon>
              <n-icon><hardware-chip-outline /></n-icon>
            </template>
            去配置模型
          </n-button>
        </div>
      </n-alert>
    </div>

    <template #footer>
      <div class="fx-modal-footer">
        <n-button size="small" :disabled="store.deconstructing" @click="close">取消</n-button>
        <n-spin :show="store.deconstructing" size="small">
          <n-button size="small" type="primary" :loading="store.deconstructing" @click="submit">
            <template #icon>
              <n-icon><sparkles-outline /></n-icon>
            </template>
            开始拆书
          </n-button>
        </n-spin>
      </div>
    </template>
  </n-modal>
</template>
