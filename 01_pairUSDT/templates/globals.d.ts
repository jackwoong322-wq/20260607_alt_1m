declare const LightweightCharts: any;
declare const ALL_DATA: any;

interface Window {
  __LEGACY_CHART_DATA__?: any;
  __DASHBOARD_META__?: any;
  __DASHBOARD_MANIFEST__?: any;
  __DASHBOARD_LOAD_STATE__?: {
    loadedCycles: Set<string>;
    loadingCycles: Map<string, Promise<void>>;
    loadError: Map<string, string>;
  } | null;
  ensureCycleLoaded?: (
    coinId: string,
    cycleNumber: number,
    refreshView?: boolean,
  ) => Promise<void>;
  getCycleStatus?: (coinId: string, cycleNumber: number) => string;
}
