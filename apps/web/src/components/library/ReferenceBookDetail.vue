<script setup lang="ts">
import {
  REFERENCE_PLATFORM_LABELS,
  REFERENCE_SOURCE_TYPE_LABELS,
  type ReferenceBlueprintDto,
  type ReferenceBookDetail,
  type ReferenceChapterDetail,
  type ReferenceChapterSummary,
} from '@fanxiaoshuo/shared';
import { NButton, NDrawer, NDrawerContent, NIcon, NSpin, NTag } from 'naive-ui';
import {
  BookOutline,
  ColorWandOutline,
  DocumentTextOutline,
  LayersOutline,
  SparklesOutline,
  TrashOutline,
} from '@vicons/ionicons5';
import { computed } from 'vue';
import { formatDateTime, formatInteger, formatUsd, formatWordCount } from '@/utils/format';

/**
 * 参考书详情面板（书库页右栏）。
 *
 * 只渲染目录元信息：样章正文必须点击后经 `GET .../chapters/:chapterId`
 * 按需拉取，因此这里内嵌一个阅读抽屉，正文就绪后才展示内容。
 */

const props = defineProps<{
  book: ReferenceBookDetail | null;
  loading: boolean;
  chapter: ReferenceChapterDetail | null;
  chapterLoading: boolean;
  deconstructing: boolean;
  deleting: boolean;
}>();

const emit = defineEmits<{
  deconstruct: [];
  'read-chapter': [chapterId: string];
  'close-chapter': [];
  delete: [refBookId: string];
  'open-blueprint': [blueprintId: string];
}>();

const readerVisible = computed<boolean>({
  get: () => props.chapter !== null || props.chapterLoading,
  set: (value) => {
    if (!value) {
      emit('close-chapter');
    }
  },
});

const metrics = computed(() => {
  const book = props.book;
  if (book === null) {
    return [];
  }
  return [
    { label: '样章数', value: `${formatInteger(book.chapterCount)} 章` },
    { label: '总字数', value: formatWordCount(book.totalWordCount) },
    { label: '题材', value: book.genre.trim().length > 0 ? book.genre : '未标注' },
    {
      label: '书单标注字数',
      value:
        book.metrics.wordCountHint === null || book.metrics.wordCountHint === undefined
          ? '—'
          : formatWordCount(book.metrics.wordCountHint),
    },
    {
      label: '书单评分',
      value:
        book.metrics.rating === null || book.metrics.rating === undefined
          ? '—'
          : book.metrics.rating.toFixed(1),
    },
    { label: '热度备注', value: book.metrics.heatScore ?? '—' },
  ];
});

function chapterBadge(chapter: ReferenceChapterSummary): string {
  return `第 ${chapter.chapterIndex + 1} 章`;
}

function openChapter(chapterId: string): void {
  emit('read-chapter', chapterId);
}

function openBlueprint(blueprint: ReferenceBlueprintDto): void {
  emit('open-blueprint', blueprint.id);
}
</script>

<template>
  <section class="fx-lib-detail">
    <n-spin :show="loading">
      <div v-if="book === null" class="fx-empty">
        从左侧选择一本参考书，即可查看元信息、样章目录与已拆出的风格蓝图。
      </div>

      <template v-else>
        <header class="fx-lib-detail__head">
          <div class="fx-lib-detail__title-block">
            <div class="fx-lib-detail__eyebrow">
              <n-tag size="tiny" round :bordered="false" type="info">
                {{ REFERENCE_PLATFORM_LABELS[book.platform] }}
              </n-tag>
              <n-tag size="tiny" round :bordered="false">
                {{ REFERENCE_SOURCE_TYPE_LABELS[book.sourceType] }}
              </n-tag>
              <n-tag v-if="book.hasBlueprint" size="tiny" round :bordered="false" type="success">
                已拆书
              </n-tag>
            </div>
            <h2 class="fx-lib-detail__title">{{ book.title }}</h2>
            <div class="fx-lib-detail__meta">
              <span>{{ book.author.trim().length > 0 ? book.author : '作者未标注' }}</span>
              <span>·</span>
              <span>更新于 {{ formatDateTime(book.updatedAt) }}</span>
            </div>
          </div>

          <div class="fx-lib-detail__actions">
            <n-button
              size="small"
              type="primary"
              :loading="deconstructing"
              :disabled="book.chapterCount === 0"
              @click="emit('deconstruct')"
            >
              <template #icon>
                <n-icon><sparkles-outline /></n-icon>
              </template>
              AI 拆书
            </n-button>
            <n-button size="small" quaternary type="error" :loading="deleting" @click="emit('delete', book.id)">
              <template #icon>
                <n-icon><trash-outline /></n-icon>
              </template>
              删除
            </n-button>
          </div>
        </header>

        <div v-if="book.tags.length > 0" class="fx-lib-badges">
          <n-tag v-for="tag in book.tags" :key="tag" size="small" round :bordered="false">
            #{{ tag }}
          </n-tag>
        </div>

        <div class="fx-lib-metrics">
          <div v-for="item in metrics" :key="item.label" class="fx-lib-metric">
            <span class="fx-lib-metric__label">{{ item.label }}</span>
            <span class="fx-lib-metric__value">{{ item.value }}</span>
          </div>
        </div>

        <p v-if="book.synopsis.trim().length > 0" class="fx-lib-detail__synopsis">
          {{ book.synopsis }}
        </p>
        <p v-else-if="book.metrics.notes !== undefined" class="fx-lib-detail__synopsis">
          备注：{{ book.metrics.notes }}
        </p>

        <div class="fx-lib-detail__grid">
          <div class="fx-lib-block">
            <div class="fx-lib-block__head">
              <span class="fx-lib-block__title">
                <n-icon size="14"><document-text-outline /></n-icon>
                样章目录
              </span>
              <span class="fx-tertiary" style="font-size: 11px">点击按需读取正文</span>
            </div>
            <div v-if="book.chapters.length === 0" class="fx-empty">
              这本书还没有样章，可导入 TXT / EPUB 补充正文。
            </div>
            <ul v-else class="fx-lib-chapter-list">
              <li
                v-for="chapter in book.chapters"
                :key="chapter.id"
                class="fx-lib-chapter-item"
                @click="openChapter(chapter.id)"
              >
                <span class="fx-lib-chapter-item__index">{{ chapterBadge(chapter) }}</span>
                <span class="fx-lib-chapter-item__title">{{ chapter.title }}</span>
                <span class="fx-lib-chapter-item__words">{{ formatWordCount(chapter.wordCount) }}</span>
              </li>
            </ul>
          </div>

          <div class="fx-lib-block">
            <div class="fx-lib-block__head">
              <span class="fx-lib-block__title">
                <n-icon size="14"><layers-outline /></n-icon>
                已拆蓝图
              </span>
              <n-button size="tiny" quaternary @click="emit('deconstruct')">
                <template #icon>
                  <n-icon><color-wand-outline /></n-icon>
                </template>
                再拆一份
              </n-button>
            </div>
            <div v-if="book.blueprints.length === 0" class="fx-empty">
              还没有拆书蓝图。点击「AI 拆书」提炼黄金三章、文风 DNA 与冲突公式。
            </div>
            <div v-else class="fx-lib-blueprint-mini-list">
              <button
                v-for="blueprint in book.blueprints"
                :key="blueprint.id"
                type="button"
                class="fx-lib-blueprint-mini"
                @click="openBlueprint(blueprint)"
              >
                <div class="fx-lib-blueprint-mini__head">
                  <n-icon size="14"><book-outline /></n-icon>
                  <strong>{{ blueprint.title }}</strong>
                  <n-tag size="tiny" round :bordered="false" type="info">
                    {{ REFERENCE_PLATFORM_LABELS[blueprint.platformFlavor] }}
                  </n-tag>
                </div>
                <p class="fx-lib-blueprint-mini__summary">
                  {{ blueprint.summary.trim().length > 0 ? blueprint.summary : '尚无摘要' }}
                </p>
                <div class="fx-lib-blueprint-mini__meta">
                  <span>取样 {{ blueprint.analyzedChapters }} 章</span>
                  <span>·</span>
                  <span>{{ formatUsd(blueprint.estimatedCostUsd) }}</span>
                  <span>·</span>
                  <span>{{ formatDateTime(blueprint.updatedAt) }}</span>
                </div>
              </button>
            </div>
          </div>
        </div>
      </template>
    </n-spin>

    <n-drawer v-model:show="readerVisible" :width="620" placement="right">
      <n-drawer-content closable>
        <template #header>
          <div class="fx-lib-reader__head">
            <n-icon size="16"><document-text-outline /></n-icon>
            <span>{{ chapter?.title ?? '正在读取样章…' }}</span>
          </div>
        </template>
        <n-spin :show="chapterLoading">
          <div v-if="chapter !== null" class="fx-lib-reader">
            <div class="fx-lib-reader__meta">
              <span>第 {{ chapter.chapterIndex + 1 }} 章</span>
              <span>·</span>
              <span>{{ formatWordCount(chapter.wordCount) }}</span>
              <span>·</span>
              <span>导入于 {{ formatDateTime(chapter.createdAt) }}</span>
            </div>
            <div class="fx-lib-reader__body">{{ chapter.contentText }}</div>
          </div>
          <div v-else class="fx-empty">正在按需加载本章正文…</div>
        </n-spin>
      </n-drawer-content>
    </n-drawer>
  </section>
</template>
