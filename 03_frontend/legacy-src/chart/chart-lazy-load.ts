// Web version of 01_pairUSDT/templates/chart-lazy-load.ts, with coins loaded from Binance.
// The 033 HTML chart uses the shared version, so apply shared changes to both files.
import { loadCatalog, mergeCatalog, loadBinanceCycle } from '../binance-menu.mjs';
import type { Catalog, Coin, CycleInfo, LoadedCoin, LoadedCycle, Manifest } from '../types.js';

declare const ALL_DATA: Record<string, LoadedCoin>;

let catalog: Catalog | undefined;
let sourceManifest: Manifest | null | undefined;
let menuManifest: Manifest | null = null;
export async function initializeCatalog(): Promise<void> {
  try {
    catalog = await loadCatalog();
  } catch (error) {
    console.warn('Binance catalog unavailable', error);
  }
}

type CycleStatus = 'unloaded' | 'loading' | 'error' | 'empty' | 'loaded';

type DashboardLoadState = {
  loadedCycles: Set<string>;
  loadingCycles: Map<string, Promise<void>>;
  loadError: Map<string, string>;
};

function getLoadState(): DashboardLoadState {
  const win = window as any;
  if (!win.__DASHBOARD_LOAD_STATE__) {
    win.__DASHBOARD_LOAD_STATE__ = {
      loadedCycles: new Set<string>(),
      loadingCycles: new Map<string, Promise<void>>(),
      loadError: new Map<string, string>(),
    };
  }
  return win.__DASHBOARD_LOAD_STATE__;
}

export function cycleKey(coinId: string, cycleNumber: number): string {
  return `${coinId}:${cycleNumber}`;
}

export function getDashboardManifest(): Manifest | null {
  const manifest: Manifest | null = window.__DASHBOARD_MANIFEST__ || null;
  if (!catalog) return manifest;
  if (sourceManifest !== manifest) {
    sourceManifest = manifest;
    menuManifest = mergeCatalog(manifest, catalog);
  }
  return menuManifest;
}

export function findManifestCoin(coinId: string): Coin | null {
  const manifest = getDashboardManifest();
  return (
    manifest?.coins?.find((coin) => coin.coin_id === coinId) || null
  );
}

export function getManifestCoins(): Coin[] {
  const manifest = getDashboardManifest();
  if (manifest?.coins?.length) return manifest.coins;
  return Object.entries(ALL_DATA || {}).map(([coinId, coinData]) => ({
    coin_id: coinId,
    symbol: coinData?.symbol,
    name: coinData?.name,
    rank: coinData?.rank,
    cycles: coinData?.cycles || [],
  }));
}

export function findManifestCycle(coinId: string, cycleNumber: number): CycleInfo | null {
  const coin = findManifestCoin(coinId);
  return (
    coin?.cycles?.find(
      (cycle) => Number(cycle.cycle_number) === Number(cycleNumber),
    ) ||
    findLoadedCycle(coinId, cycleNumber) ||
    null
  );
}

export function getCycleDisplayName(coinId: string, cycleNumber: number): string {
  const manifestCycle = findManifestCycle(coinId, cycleNumber);
  if (manifestCycle?.cycle_name) return String(manifestCycle.cycle_name);
  const loadedCycle = findLoadedCycle(coinId, cycleNumber);
  if (loadedCycle?.cycle_name) return String(loadedCycle.cycle_name);
  return `Cycle ${cycleNumber}`;
}

function findLoadedCycle(coinId: string, cycleNumber: number): LoadedCycle | null {
  return (
    ALL_DATA?.[coinId]?.cycles?.find(
      (cycle) => Number(cycle.cycle_number) === Number(cycleNumber),
    ) || null
  );
}

function cycleHasSeries(cycle: LoadedCycle | null): boolean {
  return Boolean(
    cycle &&
      Array.isArray(cycle.data) &&
      cycle.data.length > 0,
  );
}

export function initLoadStateFromInitial(): void {
  const state = getLoadState();
  Object.entries(ALL_DATA || {}).forEach(([coinId, coinData]) => {
    (coinData?.cycles || []).forEach((cycle) => {
      const number = Number(cycle.cycle_number);
      if (Number.isFinite(number)) {
        state.loadedCycles.add(cycleKey(coinId, number));
      }
    });
  });
}

export function isCycleAvailable(coinId: string, cycleNumber: number): boolean {
  const manifest = getDashboardManifest();
  const manifestCycle = findManifestCycle(coinId, cycleNumber);
  if (manifest?.coins?.length) {
    return Boolean(manifestCycle && manifestCycle.can_lazy_load !== false);
  }
  return Boolean(findLoadedCycle(coinId, cycleNumber));
}

export function getCycleStatus(
  coinId: string,
  cycleNumber: number,
): CycleStatus {
  const key = cycleKey(coinId, cycleNumber);
  const state = getLoadState();
  if (state.loadingCycles.has(key)) return 'loading';
  if (state.loadError.has(key)) return 'error';
  if (state.loadedCycles.has(key)) {
    return cycleHasSeries(findLoadedCycle(coinId, cycleNumber))
      ? 'loaded'
      : 'empty';
  }
  return 'unloaded';
}

function mergeCycle(coinId: string, cycle: LoadedCycle): void {
  let coinData = ALL_DATA[coinId];
  if (!coinData) {
    const manifestCoin = findManifestCoin(coinId);
    coinData = ALL_DATA[coinId] = {
      symbol: manifestCoin?.symbol || coinId,
      name: manifestCoin?.name || coinId,
      rank: manifestCoin?.rank,
      cycles: [],
    };
  }
  const cycles = Array.isArray(coinData.cycles) ? coinData.cycles : (coinData.cycles = []);
  const cycleNumber = Number(cycle.cycle_number);
  const idx = cycles.findIndex(
    (item) => Number(item.cycle_number) === cycleNumber,
  );
  if (idx >= 0) cycles[idx] = cycle;
  else cycles.push(cycle);
}

function refreshDashboardView(): void {
  const win = window as any;
  if (typeof win.buildCycleToggles === 'function') {
    win.buildCycleToggles();
  }
  if (typeof win.drawChart === 'function') {
    win.drawChart();
  }
}

export async function ensureCycleLoaded(
  coinId: string,
  cycleNumber: number,
  refreshView = true,
): Promise<void> {
  if (!isCycleAvailable(coinId, cycleNumber)) return;

  const status = getCycleStatus(coinId, cycleNumber);
  if (status === 'loaded' || status === 'empty') return;

  const key = cycleKey(coinId, cycleNumber);
  const state = getLoadState();
  const existing = state.loadingCycles.get(key);
  if (existing) return existing;

  const promise = (async () => {
    let shouldRefreshView = false;
    try {
      const coin = findManifestCoin(coinId);
      if (coin?.binanceOrigin) {
        mergeCycle(coinId, await loadBinanceCycle(coin, cycleNumber));
        state.loadedCycles.add(key);
        state.loadError.delete(key);
        shouldRefreshView = true;
        return;
      }
      let fetchFn = (window as any).__fetchCycleData_frontend;
      if (!fetchFn) {
        try {
          fetchFn = (window.parent as any)?.__fetchCycleData_frontend;
        } catch (_) {
          // cross-origin frame access guard
        }
      }
      const payload = typeof fetchFn === 'function' ? await fetchFn(coinId, cycleNumber) : null;
      if (!payload?.cycle) {
        throw new Error(`Failed to load cycle data: ${coinId} cycle ${cycleNumber}`);
      }
      mergeCycle(coinId, payload.cycle);
      state.loadedCycles.add(key);
      state.loadError.delete(key);
      shouldRefreshView = true;
    } catch (error) {
      state.loadError.set(
        key,
        error instanceof Error ? error.message : String(error),
      );
      shouldRefreshView = true;
      throw error;
    } finally {
      state.loadingCycles.delete(key);
      if (refreshView && shouldRefreshView) {
        refreshDashboardView();
      }
    }
  })();

  state.loadingCycles.set(key, promise);
  return promise;
}

export async function ensureSelectionLoaded(
  coinIds: string[],
  cycleNumbers: number[],
): Promise<void> {
  await Promise.allSettled(
    coinIds.flatMap((coinId) =>
      cycleNumbers.map((cycleNumber) => ensureCycleLoaded(coinId, cycleNumber, false)),
    ),
  );
}

(window as any).ensureCycleLoaded = ensureCycleLoaded;
(window as any).getCycleStatus = getCycleStatus;
initLoadStateFromInitial();
