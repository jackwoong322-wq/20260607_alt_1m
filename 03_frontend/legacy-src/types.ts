export type CycleInfo = {
  cycle_number: number;
  cycle_name?: string;
  peak_date: string;
  next_peak_date?: string;
  can_lazy_load?: boolean;
};

type CoinBase = {
  coin_id: string;
  symbol?: string;
  name?: string;
  rank?: number | null;
  cycles?: CycleInfo[];
  binanceNumber?: string;
};
export type RankedCoin = CoinBase & { binanceOrigin?: undefined };
export type BinanceCoin = CoinBase & { symbol: string; binanceOrigin: string; cycles: CycleInfo[] };
export type Coin = RankedCoin | BinanceCoin;

export type Manifest = {
  coins?: Coin[];
  default_coin_id?: string | null;
  default_cycle_number?: number | null;
};
export type Catalog = { apiOrigin: string; symbols: string[] };

export type Candle = { date: string; open: number; high: number; low: number; close: number };
export type CyclePoint = { x: number; date?: string; close: number; high?: number; low?: number };
export type LoadedCycle = CycleInfo & { data?: CyclePoint[] };
export type LoadedCoin = {
  symbol?: string;
  name?: string;
  rank?: number | null;
  cycles?: LoadedCycle[];
};
