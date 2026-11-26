import { describe, expect, it } from 'vitest';
import { countNovelWords } from '../utils/word-count.js';
import { DEFAULT_AI_CLICHE_PATTERNS, scanAiCliches } from '../utils/deslop.js';

/** 生成长度为 `length` 的干净正文（不含任何内置套话）。 */
function pureText(length: number): string {
  return '雪'.repeat(length);
}

describe('DEFAULT_AI_CLICHE_PATTERNS', () => {
  it('至少覆盖 36 条高频中文 AI 套话', () => {
    expect(DEFAULT_AI_CLICHE_PATTERNS.length).toBeGreaterThanOrEqual(36);
  });

  it('词条互不重复且均 ≥ 2 字（避免单字误伤正常行文）', () => {
    expect(new Set(DEFAULT_AI_CLICHE_PATTERNS).size).toBe(DEFAULT_AI_CLICHE_PATTERNS.length);
    for (const term of DEFAULT_AI_CLICHE_PATTERNS) {
      expect(term.trim()).toBe(term);
      expect(term.length).toBeGreaterThanOrEqual(2);
      // 全部为中文词条，禁止混入英文标识
      expect(/[\u4e00-\u9fa5]/.test(term)).toBe(true);
    }
  });

  it('覆盖设计文档点名的代表词条', () => {
    for (const term of ['不由得', '眼中闪过一丝', '空气仿佛凝固', '总而言之', '与此同时', '深吸一口气']) {
      expect(DEFAULT_AI_CLICHE_PATTERNS).toContain(term);
    }
  });
});

describe('scanAiCliches 基础统计', () => {
  it('空文本为零命中且洁净度满分', () => {
    const result = scanAiCliches('');
    expect(result.wordCount).toBe(0);
    expect(result.totalMatches).toBe(0);
    expect(result.matchesByTerm).toEqual({});
    expect(result.uniqueCliches).toEqual([]);
    expect(result.clicheDensityPer1k).toBe(0);
    expect(result.aiFlavorScore).toBe(100);
  });

  it('纯空白文本同样按空文本处理', () => {
    const result = scanAiCliches('  \n\t　');
    expect(result.wordCount).toBe(0);
    expect(result.clicheDensityPer1k).toBe(0);
    expect(result.aiFlavorScore).toBe(100);
  });

  it('干净正文零命中且洁净度满分', () => {
    const result = scanAiCliches('陆沉把断刃插回鞘中，转身走向雨里。');
    expect(result.totalMatches).toBe(0);
    expect(result.uniqueCliches).toEqual([]);
    expect(result.aiFlavorScore).toBe(100);
    expect(result.clicheDensityPer1k).toBe(0);
  });

  it('统计单条命中次数与词表', () => {
    const result = scanAiCliches('他不由得停下脚步。');
    expect(result.wordCount).toBe(countNovelWords('他不由得停下脚步。'));
    expect(result.matchesByTerm).toEqual({ 不由得: 1 });
    expect(result.totalMatches).toBe(1);
    expect(result.uniqueCliches).toEqual(['不由得']);
  });

  it('同一词条多次出现累计计数', () => {
    const result = scanAiCliches('不由得，还是不由得。');
    expect(result.matchesByTerm).toEqual({ 不由得: 2 });
    expect(result.totalMatches).toBe(2);
    expect(result.uniqueCliches).toEqual(['不由得']);
  });

  it('多词条命中按命中次数降序、同分按词条升序排列', () => {
    const result = scanAiCliches('不由得，还是不由得，眼中闪过一丝冷意。');
    expect(result.totalMatches).toBe(3);
    expect(result.uniqueCliches).toEqual(['不由得', '眼中闪过一丝']);
    expect(result.matchesByTerm['不由得']).toBe(2);
    expect(result.matchesByTerm['眼中闪过一丝']).toBe(1);
  });

  it('matchesByTerm 仅包含真正命中的词条', () => {
    const result = scanAiCliches('他深吸一口气，继续往前。');
    expect(Object.keys(result.matchesByTerm)).toEqual(['深吸一口气']);
    expect(result.matchesByTerm['空气中弥漫着诡异']).toBeUndefined();
  });
});

describe('scanAiCliches 千字密度与洁净度评分', () => {
  it('1000 字单命中：密度 1.00、评分 88', () => {
    const result = scanAiCliches(`不由得${pureText(997)}`);
    expect(result.wordCount).toBe(1000);
    expect(result.totalMatches).toBe(1);
    expect(result.clicheDensityPer1k).toBe(1);
    expect(result.aiFlavorScore).toBe(88);
  });

  it('3000 字单命中：密度保留两位小数（0.33）、评分 89', () => {
    const result = scanAiCliches(`不由得${pureText(2997)}`);
    expect(result.wordCount).toBe(3000);
    expect(result.clicheDensityPer1k).toBe(0.33);
    expect(result.aiFlavorScore).toBe(89);
  });

  it('短片段命中密集时评分夹紧到 0（不会出现负分）', () => {
    const result = scanAiCliches('不由得。');
    expect(result.clicheDensityPer1k).toBe(250);
    expect(result.aiFlavorScore).toBe(0);
  });

  it('命中越多评分越低且始终落在 [0, 100] 的整数区间', () => {
    const texts = [
      '',
      pureText(1200),
      `不由得${pureText(1197)}`,
      `不由得深吸一口气${pureText(1188)}`,
      '不由得深吸一口气，眼中闪过一丝慌乱，空气仿佛凝固，瞳孔骤缩。',
    ];

    let previousScore = 101;
    for (const text of texts) {
      const result = scanAiCliches(text);
      expect(Number.isInteger(result.aiFlavorScore)).toBe(true);
      expect(result.aiFlavorScore).toBeGreaterThanOrEqual(0);
      expect(result.aiFlavorScore).toBeLessThanOrEqual(100);
      expect(result.aiFlavorScore).toBeLessThanOrEqual(previousScore);
      previousScore = result.aiFlavorScore;
    }
    expect(previousScore).toBe(0);
  });

  it('评分与命中统计互相自洽（零命中必为满分）', () => {
    for (const text of ['', pureText(500), '他收刀，走人。']) {
      const result = scanAiCliches(text);
      expect(result.totalMatches).toBe(0);
      expect(result.aiFlavorScore).toBe(100);
    }
  });
});

describe('scanAiCliches 追加词表（参考蓝图 forbiddenCliches）', () => {
  it('合并参考蓝图声明的禁用套话', () => {
    const result = scanAiCliches('剑光一闪，灵光一闪，灵光一闪。', ['灵光一闪']);
    expect(result.matchesByTerm).toEqual({ 灵光一闪: 2 });
    expect(result.totalMatches).toBe(2);
    expect(result.uniqueCliches).toEqual(['灵光一闪']);
  });

  it('追加词与内置词并存且各自独立计数', () => {
    const result = scanAiCliches('他不由得灵光一闪。', ['灵光一闪']);
    expect(result.totalMatches).toBe(2);
    expect(result.uniqueCliches).toEqual(['不由得', '灵光一闪']);
  });

  it('重复声明的词条不会重复计数', () => {
    const result = scanAiCliches('不由得。', ['不由得', '  不由得  ']);
    expect(result.matchesByTerm).toEqual({ 不由得: 1 });
    expect(result.totalMatches).toBe(1);
  });

  it('过滤空串与长度 < 2 的误伤短词', () => {
    const result = scanAiCliches('好的人。', ['', '   ', '好', '的', '人']);
    expect(result.totalMatches).toBe(0);
    expect(result.uniqueCliches).toEqual([]);
    expect(result.aiFlavorScore).toBe(100);
  });

  it('追加词表为空数组时行为与不传一致', () => {
    const text = '他不由得深吸一口气。';
    expect(scanAiCliches(text, [])).toEqual(scanAiCliches(text));
  });
});

describe('scanAiCliches 确定性', () => {
  it('同一输入多次扫描结果完全一致（纯函数、零随机）', () => {
    const text = '他不由得深吸一口气，眼中闪过一丝慌乱，空气仿佛凝固。';
    const first = scanAiCliches(text, ['灵光一闪']);
    const second = scanAiCliches(text, ['灵光一闪']);
    expect(second).toEqual(first);
    expect(second).toEqual({
      wordCount: first.wordCount,
      matchesByTerm: { ...first.matchesByTerm },
      totalMatches: first.totalMatches,
      uniqueCliches: [...first.uniqueCliches],
      clicheDensityPer1k: first.clicheDensityPer1k,
      aiFlavorScore: first.aiFlavorScore,
    });
  });

  it('返回的命中词表顺序稳定，可直接做前后对比展示', () => {
    const text = '宛如。犹如。刹那间。';
    const first = scanAiCliches(text);
    const second = scanAiCliches(text);
    expect(second.uniqueCliches).toEqual(first.uniqueCliches);
    expect(second.matchesByTerm).toEqual(first.matchesByTerm);
    expect(second.aiFlavorScore).toBe(first.aiFlavorScore);
  });
});
