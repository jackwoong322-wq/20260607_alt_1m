// Chart initialization & global error handling
import { chartState, type ChartState } from './chart-logic.js';
import { cycleTimeScaleOptions } from './chart-time-axis.js';
import { scheduleRedrawBoxMarks } from './chart-render-overlays.js';

declare const LightweightCharts: any;

// lightweight-charts Value is null 에러 감지용 전역 핸들러
window.addEventListener('error', (e: ErrorEvent) => {
  const msg = e.message ?? (e.error as Error)?.message ?? '';
  if (msg.includes('Value is null')) {
    const count = ((window as any).__nullErrorCount ?? 0) + 1;
    (window as any).__nullErrorCount = count;
    const err = e.error as Error | undefined;
    console.warn('[VALUE_IS_NULL]', count, msg, err?.stack);
  }
});

const MIN_CHART_WIDTH = 400;
const MIN_CHART_HEIGHT = 300;
const phoneLayout = '(max-width: 600px), (max-width: 960px) and (max-height: 480px) and (pointer: coarse)';

export function updateCycleTimeAxis(state: ChartState): void {
  if (!document.getElementById('openMobileChartControls')) return;
  const isMobile = window.matchMedia(phoneLayout).matches;
  const visible = Object.values(state.seriesMetaMap);
  const singleCycle = isMobile && state.selectedCoins.length === 1 && state.activeCycles.size === 1 && visible.length === 1
    ? visible[0].cycle
    : undefined;
  const timeScale = cycleTimeScaleOptions(isMobile, singleCycle);
  state.chart.applyOptions({ timeScale, localization: { timeFormatter: timeScale.tickMarkFormatter } });
}

// ── Init Chart ────────────────────────────────────────
export function initChart(): void {
  const el = document.getElementById('chart');
  if (!el) return;
  const cw = el.clientWidth ?? 0;
  const ch = el.clientHeight ?? 0;
  const w = Math.max(cw, MIN_CHART_WIDTH);
  const h = Math.max(ch, MIN_CHART_HEIGHT);
  chartState.chart = LightweightCharts.createChart(el, {
    width: w,
    height: h,
    layout: {
      background: { color: '#080c14' },
      textColor: '#c8d8f0',
    },
    grid: {
      vertLines: { color: '#1e2d45' },
      horzLines: { color: '#1e2d45' },
    },
    crosshair: { mode: LightweightCharts.CrosshairMode.Normal },
    rightPriceScale: {
      borderColor: '#1e2d45',
      scaleMargins: { top: 0.05, bottom: 0.05 },
    },
    localization: {
      timeFormatter: (v: any) => `Day ${v}`,
    },
    timeScale: {
      borderColor: '#1e2d45',
      tickMarkFormatter: (v: any) => `Day ${v}`,
    },
    handleScroll: true,
    handleScale: true,
  });

  new ResizeObserver(() => {
    if (!chartState.chart) return;
    const width = el.clientWidth ?? 0;
    const height = el.clientHeight ?? 0;
    if (width > 0 && height > 0) {
      chartState.chart.applyOptions({ width, height });
    }
  }).observe(el);

  window.matchMedia(phoneLayout).addEventListener('change', () => updateCycleTimeAxis(chartState));

  chartState.chart.timeScale().subscribeVisibleTimeRangeChange(() =>
    scheduleRedrawBoxMarks(),
  );
  chartState.chart.timeScale().subscribeVisibleLogicalRangeChange(() =>
    scheduleRedrawBoxMarks(),
  );
}

