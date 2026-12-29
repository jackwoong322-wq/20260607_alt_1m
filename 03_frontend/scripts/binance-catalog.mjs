import { readFile, rename, writeFile } from 'node:fs/promises';
import { loadEnv } from 'vite';

export function buildCatalog({ symbols, serverTime }) {
  if (!Number.isFinite(serverTime)) throw new Error('Invalid exchange time');
  const assets = new Set();
  for (const pair of symbols) {
    if (pair?.quoteAsset !== 'USDT' || pair.status !== 'TRADING' || pair.isSpotTradingAllowed !== true) continue;
    if (typeof pair.baseAsset === 'string' && /^[\p{L}\p{N}]+$/u.test(pair.baseAsset)) {
      assets.add(pair.baseAsset);
    }
  }
  if (!assets.size) throw new Error('Empty Binance catalog');
  return { asOf: new Date(serverTime).toISOString().slice(0, 10), symbols: [...assets].sort() };
}

export async function fetchCatalog(base, fetcher = fetch) {
  const url = new URL('/api/v3/exchangeInfo', base);
  if (url.protocol !== 'https:') throw new Error('Binance requires an HTTPS origin');
  url.search = new URLSearchParams({ permissions: 'SPOT', showPermissionSets: 'false', symbolStatus: 'TRADING' });
  const response = await fetcher(url, { signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error(`Binance HTTP ${response.status}`);
  return { ...buildCatalog(await response.json()), apiOrigin: url.origin };
}

// A truncated response must not replace the menu, so a sharp drop is refused.
const minimumShare = 0.8;
async function rejectSharpDrop(symbols, target) {
  const previous = await readFile(target, 'utf8').then(text => JSON.parse(text).symbols.length).catch(() => 0);
  if (symbols.length < previous * minimumShare) {
    throw new Error(`Binance returned ${symbols.length} symbols, down from ${previous}. Delete binance-usdt.json first if this is correct.`);
  }
}

export async function updateCatalog(base, target, { optional = false, fetcher } = {}) {
  if (!base) {
    if (optional) return;
    throw new Error('Set VITE_BINANCE_API_BASE to the Binance public API origin.');
  }
  try {
    const catalog = await fetchCatalog(base, fetcher);
    await rejectSharpDrop(catalog.symbols, target);
    const temporary = new URL('binance-usdt.json.tmp', target);
    await writeFile(temporary, JSON.stringify(catalog, null, 2) + '\n');
    await rename(temporary, target);
    console.log(`Binance USDT: ${catalog.symbols.length} symbols as of ${catalog.asOf}`);
  } catch (error) {
    if (!optional) throw error;
    console.warn('Keeping the bundled Binance catalog.', error.message);
  }
}

if (import.meta.main) {
  const { VITE_BINANCE_API_BASE } = loadEnv('production', process.cwd());
  const target = new URL('../public/legacy/binance-usdt.json', import.meta.url);
  await updateCatalog(VITE_BINANCE_API_BASE, target, { optional: process.argv.includes('--optional') });
}
