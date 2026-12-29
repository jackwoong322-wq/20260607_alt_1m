import type { IChartApi, ISeriesApi } from 'lightweight-charts';
import type { Candle, Coin } from './types.js';

type PricePoint = Omit<Candle, 'date'> & { time: string };
type PriceChartOptions = {
  charts: Pick<typeof import('lightweight-charts'), 'createChart'>;
  coins: Coin[];
  selectedCoin: () => string | undefined;
  loadCandles: (coinId: string, signal: AbortSignal) => Promise<Candle[]>;
};

const phoneLayout = '(max-width: 600px), (max-width: 960px) and (max-height: 480px) and (pointer: coarse)';
const isoDate = /^\d{4}-\d{2}-\d{2}$/;

export function normalizePriceCandles(rows: Candle[]): PricePoint[] {
  const byDate = new Map<string, PricePoint>();
  for (const row of rows) {
    const { date, open, high, low, close } = row ?? {};
    if (!isoDate.test(date)) continue;
    const parsed = Date.parse(date);
    if (!Number.isFinite(parsed) || new Date(parsed).toISOString().slice(0, 10) !== date) continue;
    if (![open, high, low, close].every((price) => Number.isFinite(price) && price > 0)) continue;
    if (high < Math.max(open, close) || low > Math.min(open, close)) continue;
    byDate.set(date, { time: date, open, high, low, close });
  }
  return [...byDate.values()].sort((a, b) => a.time.localeCompare(b.time)).slice(-90);
}

export function priceFormat(close: number) {
  const precision = close >= 1 ? 2 : close >= 0.01 ? 4 : 8;
  return { type: 'price' as const, precision, minMove: 10 ** -precision };
}

export function setupMobilePriceChart(
  document: Document, { charts, coins, selectedCoin, loadCandles }: PriceChartOptions,
): void {
  const window = document.defaultView!;
  const cycleTab = document.getElementById('cycleViewTab')!;
  const priceTab = document.getElementById('priceViewTab') as HTMLButtonElement;
  const cyclePanel = document.getElementById('cycleChartPanel')!;
  const pricePanel = document.getElementById('priceChartPanel')!;
  const coinSelect = document.getElementById('priceCoin') as HTMLSelectElement;
  const chartElement = document.getElementById('priceChart')!;
  const message = document.getElementById('priceChartMessage')!;
  const status = document.getElementById('priceChartStatus')!;
  const retry = document.getElementById('retryPriceChart')!;
  const phone = window.matchMedia(phoneLayout);
  let chart: IChartApi | undefined;
  let candles: ISeriesApi<'Candlestick'> | undefined;
  let request: AbortController | undefined;
  let previousCycleCoin: string | undefined;

  for (const coin of coins) {
    const option = document.createElement('option');
    option.value = coin.coin_id;
    option.textContent = `${coin.symbol}/USDT`;
    coinSelect.append(option);
  }

  function showStatus(text: string, canRetry = false) {
    status.textContent = text;
    message.hidden = !text;
    retry.hidden = !canRetry;
  }

  function draw(points: PricePoint[]) {
    if (!chart || !candles) {
      const style = window.getComputedStyle(document.documentElement);
      const token = (name: string) => style.getPropertyValue(name).trim();
      chart = charts.createChart(chartElement, {
        autoSize: true,
        layout: { background: { color: token('--bg-main') }, textColor: token('--text-secondary') },
        grid: { vertLines: { visible: false }, horzLines: { color: token('--border-subtle') } },
        rightPriceScale: { borderColor: token('--border-subtle') },
        timeScale: { borderColor: token('--border-subtle'), fixLeftEdge: true, fixRightEdge: true },
      });
      const up = token('--color-bull');
      const down = token('--color-bear');
      candles = chart.addCandlestickSeries({ upColor: up, downColor: down, wickUpColor: up, wickDownColor: down, borderVisible: false });
    }
    candles.applyOptions({ priceFormat: priceFormat(points[points.length - 1].close) });
    candles.setData(points);
    chart.timeScale().fitContent();
  }

  async function refreshPrice() {
    request?.abort();
    candles?.setData([]);
    if (!coinSelect.value) {
      showStatus('No coins available.');
      return;
    }
    const controller = new AbortController();
    request = controller;
    showStatus('Loading prices…');
    try {
      const rows = await loadCandles(coinSelect.value, controller.signal);
      if (controller.signal.aborted) return;
      const points = normalizePriceCandles(rows);
      if (!points.length) {
        showStatus('No daily prices available for this coin.', true);
        return;
      }
      draw(points);
      showStatus('');
    } catch (error) {
      if (!controller.signal.aborted) {
        window.console.warn('Unable to load price chart', error);
        showStatus('Unable to load prices.', true);
      }
    }
  }

  function showView(priceView: boolean) {
    if (pricePanel.hidden === !priceView) return;
    cycleTab.setAttribute('aria-selected', String(!priceView));
    priceTab.setAttribute('aria-selected', String(priceView));
    cycleTab.tabIndex = priceView ? -1 : 0;
    priceTab.tabIndex = priceView ? 0 : -1;
    cyclePanel.hidden = priceView;
    pricePanel.hidden = !priceView;
    document.body.classList.toggle('show-price-chart', priceView);
    if (priceView) {
      const coin = selectedCoin();
      if (coin && coin !== previousCycleCoin && coins.some(({ coin_id }) => coin_id === coin)) {
        coinSelect.value = coin;
      }
      previousCycleCoin = coin;
      void refreshPrice();
    } else {
      request?.abort();
    }
  }

  cycleTab.addEventListener('click', () => showView(false));
  priceTab.addEventListener('click', () => showView(true));
  cycleTab.parentElement!.addEventListener('keydown', (event) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const priceView = event.key === 'End' || (event.key !== 'Home' && event.target === cycleTab);
    showView(priceView);
    (priceView ? priceTab : cycleTab).focus();
  });
  coinSelect.addEventListener('change', refreshPrice);
  retry.addEventListener('click', refreshPrice);
  phone.addEventListener('change', () => {
    if (!phone.matches && !pricePanel.hidden) showView(false);
  });
  priceTab.disabled = false;
}
