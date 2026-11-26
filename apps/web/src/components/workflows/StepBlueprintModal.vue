/**
 * 结构化章节蓝图查看 / 在线编辑弹窗（Change 7 · 蓝图人审协同流）。
 *
 * - 逐项编辑 `chapterGoal` / `sceneBeats`（1–6 拍动态增删）/ `coreConflict` /
 *   `turningPoint` / `foreshadowingHooks` / `characterStates` / `endingHook`；
 * - 保存前用共享 `chapterBlueprintSchema` 校验，成功后调用
 *   `workflowsStore.updateStepBlueprint` 并原地刷新步骤；
 * - 非 `awaiting_approval` / `paused` 状态下仅只读查看。
 */
<script setup lang="ts">
import {
  chapterBlueprintSchema,
  type ChapterBlueprint,
  type WorkflowStepDto,
} from '@fanxiaoshuo/shared';
import {
  NAlert,
  NButton,
  NIcon,
  NInput,
  NModal,
  NTag,
  useMessage,
} from 'naive-ui';
import { AddOutline, RemoveOutline, SaveOutline } from '@vicons/ionicons5';
import { computed, ref, watch } from 'vue';
import { describeError } from '@/api/errors';
import { useWorkflowsStore } from '@/stores/workflows';

const props = defineProps<{
  show: boolean;
  runId: string;
  step: WorkflowStepDto | null;
  /** 仅 `awaiting_approval` / `paused` 允许编辑保存，其余状态只读 */
  editable: boolean;
}>();

const emit = defineEmits<{
  'update:show': [value: boolean];
  saved: [blueprint: ChapterBlueprint];
}>();

const message = useMessage();
const workflowsStore = useWorkflowsStore();

/** 与共享契约 `chapterBlueprintSchema` 的上限保持一致的前端护栏。 */
const MAX_BLUEPRINT_TEXT = 600;
const MAX_LIST_ITEM = 300;
const MAX_SCENE_BEATS = 6;
const MAX_FORESHADOWING_HOOKS = 8;
const MAX_CHARACTER_STATES = 10;
const MIN_SCENE_BEATS = 1;

const chapterGoal = ref('');
const sceneBeats = ref<string[]>(['']);
const coreConflict = ref('');
const turningPoint = ref('');
const hooksText = ref('');
const characterStatesText = ref('');
const endingHook = ref('');
const formError = ref<string | null>(null);

const saving = computed(
  () => props.step !== null && workflowsStore.savingBlueprintStepId === props.step.id,
);

const canEdit = computed(() => props.editable && props.step !== null);

const filledBeats = computed(() => sceneBeats.value.filter((beat) => beat.trim().length > 0).length);

const hooksCount = computed(() => splitLines(hooksText.value, MAX_FORESHADOWING_HOOKS).length);
const characterStatesCount = computed(
  () => splitLines(characterStatesText.value, MAX_CHARACTER_STATES).length,
);

/** 按行切分多行文本为条目数组（自动去空行并截断上限，与服务端契约一致）。 */
function splitLines(text: string, limit: number): string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .slice(0, limit);
}

function resetForm(): void {
  const blueprint = props.step?.blueprint ?? null;
  chapterGoal.value = blueprint?.chapterGoal ?? '';
  sceneBeats.value =
    blueprint !== null && blueprint.sceneBeats.length > 0 ? [...blueprint.sceneBeats] : [''];
  coreConflict.value = blueprint?.coreConflict ?? '';
  turningPoint.value = blueprint?.turningPoint ?? '';
  hooksText.value = (blueprint?.foreshadowingHooks ?? []).join('\n');
  characterStatesText.value = (blueprint?.characterStates ?? []).join('\n');
  endingHook.value = blueprint?.endingHook ?? '';
  formError.value = null;
}

watch(
  () => [props.show, props.step?.id, props.step?.blueprint] as const,
  () => {
    if (props.show) {
      resetForm();
    }
  },
  { immediate: true },
);

function addBeat(): void {
  if (sceneBeats.value.length >= MAX_SCENE_BEATS) {
    message.warning(`叙事节拍最多 ${MAX_SCENE_BEATS} 拍`);
    return;
  }
  sceneBeats.value = [...sceneBeats.value, ''];
}

function removeBeat(index: number): void {
  if (sceneBeats.value.length <= MIN_SCENE_BEATS) {
    message.warning(`至少保留 ${MIN_SCENE_BEATS} 个叙事节拍`);
    return;
  }
  sceneBeats.value = sceneBeats.value.filter((_, currentIndex) => currentIndex !== index);
}

function updateBeat(index: number, value: string): void {
  sceneBeats.value = sceneBeats.value.map((beat, currentIndex) =>
    currentIndex === index ? value : beat,
  );
}

function buildBlueprint(): ChapterBlueprint {
  return {
    chapterGoal: chapterGoal.value.trim(),
    sceneBeats: sceneBeats.value.map((beat) => beat.trim()).filter((beat) => beat.length > 0),
    coreConflict: coreConflict.value.trim(),
    turningPoint: turningPoint.value.trim(),
    foreshadowingHooks: splitLines(hooksText.value, MAX_FORESHADOWING_HOOKS),
    characterStates: splitLines(characterStatesText.value, MAX_CHARACTER_STATES),
    endingHook: endingHook.value.trim(),
  };
}

function close(): void {
  emit('update:show', false);
}

async function save(): Promise<void> {
  formError.value = null;
  const step = props.step;
  if (step === null) {
    return;
  }
  const parsed = chapterBlueprintSchema.safeParse(buildBlueprint());
  if (!parsed.success) {
    formError.value = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || '蓝图'}：${issue.message}`)
      .join('；');
    return;
  }

  try {
    await workflowsStore.updateStepBlueprint(props.runId, step.id, parsed.data);
    message.success(`「${step.chapterTitleSnapshot}」章节蓝图已保存`);
    emit('saved', parsed.data);
    close();
  } catch (error) {
    formError.value = describeError(error);
  }
}
</script>

<template>
  <n-modal
    :show="show"
    preset="card"
    :title="step === null ? '章节蓝图' : `章节蓝图 · ${step.chapterTitleSnapshot}`"
    style="width: 760px; max-width: 96vw"
    :bordered="false"
    :mask-closable="!saving"
    @update:show="emit('update:show', $event)"
  >
    <div class="fx-wf-blueprint-modal">
      <n-alert v-if="formError !== null" type="error" :bordered="false">{{ formError }}</n-alert>

      <n-alert v-if="!canEdit" type="info" :bordered="false">
        当前批次不处于「待人工审核蓝图」或「已暂停」状态，蓝图仅供只读查看。
      </n-alert>

      <div class="fx-wf-blueprint-modal__meta">
        <n-tag size="small" round :bordered="false" type="info">
          叙事节拍 {{ filledBeats }} / {{ MAX_SCENE_BEATS }}
        </n-tag>
        <n-tag size="small" round :bordered="false">
          伏笔 {{ hooksCount }} / {{ MAX_FORESHADOWING_HOOKS }}
        </n-tag>
        <n-tag size="small" round :bordered="false">
          人物状态 {{ characterStatesCount }} / {{ MAX_CHARACTER_STATES }}
        </n-tag>
      </div>

      <label class="fx-wf-field">
        <span class="fx-wf-field__label">本章目标</span>
        <n-input
          v-model:value="chapterGoal"
          :disabled="!canEdit"
          type="textarea"
          :maxlength="MAX_BLUEPRINT_TEXT"
          :autosize="{ minRows: 2, maxRows: 4 }"
          placeholder="一句话讲清这一章要完成什么（例如：夺回码头钥匙并暴露内鬼）"
        />
      </label>

      <div class="fx-wf-field">
        <div class="fx-wf-field__head">
          <span class="fx-wf-field__label">叙事节拍（按阅读顺序串行推进）</span>
          <n-button
            v-if="canEdit"
            size="tiny"
            secondary
            :disabled="sceneBeats.length >= MAX_SCENE_BEATS"
            @click="addBeat"
          >
            <template #icon>
              <n-icon><add-outline /></n-icon>
            </template>
            添加节拍
          </n-button>
        </div>
        <div class="fx-wf-beat-list">
          <div v-for="(beat, index) in sceneBeats" :key="index" class="fx-wf-beat">
            <span class="fx-wf-beat__index">第 {{ index + 1 }} 拍</span>
            <n-input
              :value="beat"
              :disabled="!canEdit"
              type="textarea"
              :maxlength="MAX_BLUEPRINT_TEXT"
              :autosize="{ minRows: 1, maxRows: 3 }"
              :placeholder="`第 ${index + 1} 拍的场景、行动与推进目标`"
              @update:value="updateBeat(index, $event)"
            />
            <n-button
              v-if="canEdit"
              size="tiny"
              quaternary
              type="error"
              :disabled="sceneBeats.length <= MIN_SCENE_BEATS"
              @click="removeBeat(index)"
            >
              <template #icon>
                <n-icon><remove-outline /></n-icon>
              </template>
            </n-button>
          </div>
        </div>
      </div>

      <div class="fx-wf-field-grid">
        <label class="fx-wf-field">
          <span class="fx-wf-field__label">核心冲突</span>
          <n-input
            v-model:value="coreConflict"
            :disabled="!canEdit"
            type="textarea"
            :maxlength="MAX_BLUEPRINT_TEXT"
            :autosize="{ minRows: 2, maxRows: 4 }"
            placeholder="本章不可回避的矛盾（人物之间 / 人物与环境）"
          />
        </label>
        <label class="fx-wf-field">
          <span class="fx-wf-field__label">关键转折点</span>
          <n-input
            v-model:value="turningPoint"
            :disabled="!canEdit"
            type="textarea"
            :maxlength="MAX_BLUEPRINT_TEXT"
            :autosize="{ minRows: 2, maxRows: 4 }"
            placeholder="让局势不可逆转的那一下"
          />
        </label>
      </div>

      <div class="fx-wf-field-grid">
        <label class="fx-wf-field">
          <span class="fx-wf-field__label">伏笔钩子（每行一条，最多 8 条）</span>
          <n-input
            v-model:value="hooksText"
            :disabled="!canEdit"
            type="textarea"
            :autosize="{ minRows: 3, maxRows: 6 }"
            placeholder="例如：锈蚀铜牌上的陌生徽记"
          />
        </label>
        <label class="fx-wf-field">
          <span class="fx-wf-field__label">人物状态（每行一条，最多 10 条）</span>
          <n-input
            v-model:value="characterStatesText"
            :disabled="!canEdit"
            type="textarea"
            :autosize="{ minRows: 3, maxRows: 6 }"
            placeholder="例如：沈砚：左臂受伤，仍在强撑"
          />
        </label>
      </div>

      <label class="fx-wf-field">
        <span class="fx-wf-field__label">章尾钩子（须能自然衔接下一章）</span>
        <n-input
          v-model:value="endingHook"
          :disabled="!canEdit"
          type="textarea"
          :maxlength="MAX_BLUEPRINT_TEXT"
          :autosize="{ minRows: 2, maxRows: 4 }"
          placeholder="例如：灯塔熄灭前一瞬，海面浮起第二艘船"
        />
      </label>

      <div class="fx-tertiary" style="font-size: 11.5px">
        单条文本上限 {{ MAX_BLUEPRINT_TEXT }} 字，伏笔 / 人物状态单条上限
        {{ MAX_LIST_ITEM }} 字；保存后立即生效，Worker 将严格按确认后的蓝图成文。
      </div>
    </div>

    <template #footer>
      <div class="fx-modal-footer">
        <span class="fx-tertiary" style="font-size: 11.5px">
          {{ canEdit ? '保存后需在详情页「批准蓝图并开始成文」才会放行 Phase B。' : '只读模式' }}
        </span>
        <div class="fx-inline" style="gap: 8px">
          <n-button :disabled="saving" @click="close">关闭</n-button>
          <n-button v-if="canEdit" type="primary" :loading="saving" @click="save">
            <template #icon>
              <n-icon><save-outline /></n-icon>
            </template>
            保存蓝图
          </n-button>
        </div>
      </div>
    </template>
  </n-modal>
</template>
