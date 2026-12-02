import { el } from './render.js';

let library;

/** 从 :root 读取设计 token，避免图表色值与 CSS 再次脱节；fallback 为规范色值。 */
const cssVar = (name, fallback) =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;

function loadLibrary() {
  library ||= new Promise((resolve, reject) => {
    const script = el('script', { src: '/vendor/echarts.min.js' });
    script.onload = () => globalThis.echarts ? resolve(globalThis.echarts) : reject();
    script.onerror = reject;
    document.head.append(script);
  });
  return library;
}

export function createResultChart(container) {
  let chart;
  let entries = [];
  let onSelect;
  let revision = 0;

  async function draw() {
    if (!entries.length || !container.clientWidth) return;
    const current = revision;
    try {
      const echarts = await loadLibrary();
      if (current !== revision || !container.clientWidth) return;
      if (!chart) {
        chart = echarts.init(container);
        chart.on('click', ({ dataIndex }) => {
          const entry = entries[dataIndex];
          if (entry) onSelect?.(entry);
        });
      }
      chart.resize();
      // 轴/网格/标签/默认柱色统一读 CSS token（Phase 1 v2 §8 第 3 条）
      const axisLabel = cssVar('--text-secondary', '#52524D');
      const gridLine = cssVar('--border-subtle', '#E7E7E1');
      const tickLabel = cssVar('--text-primary', '#1D1F1C');
      const defaultBar = cssVar('--color-primary-600', '#4153B0');
      chart.setOption({
        animation: false,
        grid: { left: 106, right: 40, top: 6, bottom: 32 },
        xAxis: { type: 'value', minInterval: 1, axisLabel: { color: axisLabel }, splitLine: { lineStyle: { color: gridLine } } },
        yAxis: { type: 'category', inverse: true, data: entries.map(({ label }) => label),
          axisLabel: { color: tickLabel, width: 90, overflow: 'truncate' }, axisLine: { show: false }, axisTick: { show: false } },
        series: [{ type: 'bar', barMaxWidth: 22, label: { show: true, position: 'right', color: tickLabel },
          data: entries.map(({ value, color }) => ({ value, itemStyle: { color: color || defaultBar, borderRadius: [0, 4, 4, 0] } })) }],
      });
    } catch {
      container.classList.add('chart-unavailable');
    }
  }

  const observer = new ResizeObserver(() => { void draw(); });
  observer.observe(container);
  return (nextEntries, select) => {
    entries = nextEntries;
    onSelect = select;
    revision++;
    container.style.height = `${Math.max(136, entries.length * 29 + 38)}px`;
    container.setAttribute('aria-label', entries.map(({ label, value }) => `${label} ${value} 条`).join('，'));
    if (!entries.length) chart?.clear();
    void draw();
  };
}
