const day = 86400000;
const pageSize = 1000;
export async function loadCatalog(fetcher = fetch) {
    const response = await fetcher(new URL('./binance-usdt.json', import.meta.url), {
        signal: AbortSignal.timeout(3000),
    });
    if (!response.ok)
        throw new Error(`Catalog HTTP ${response.status}`);
    return response.json();
}
export function mergeCatalog(manifest, catalog) {
    if (!manifest?.coins?.length || !Array.isArray(catalog?.symbols) ||
        typeof catalog.apiOrigin !== 'string' || !catalog.apiOrigin.startsWith('https://'))
        return manifest;
    const coins = [...manifest.coins];
    const key = (coin) => coin.symbol?.trim().toUpperCase();
    const known = new Set(coins.map(key));
    let binanceCount = coins.filter(coin => coin.binanceOrigin).length;
    const btc = coins.find(coin => key(coin) === 'BTC');
    const peaks = [...(btc?.cycles ?? [])].filter(c => Number.isFinite(Date.parse(c.peak_date)))
        .sort((a, b) => Date.parse(a.peak_date) - Date.parse(b.peak_date));
    // Share the UTC comparison windows, never BTC prices or prediction data.
    const cycles = peaks.map(({ cycle_number, cycle_name, peak_date }, index) => ({
        cycle_number, cycle_name, peak_date, next_peak_date: peaks[index + 1]?.peak_date,
    }));
    for (const symbol of catalog.symbols) {
        if (typeof symbol !== 'string' || !/^[\p{L}\p{N}]+$/u.test(symbol) || known.has(symbol.toUpperCase()))
            continue;
        known.add(symbol.toUpperCase());
        binanceCount++;
        coins.push({
            coin_id: `binance:${symbol}`, symbol, name: `${symbol}/USDT`,
            binanceNumber: '#B' + String(binanceCount).padStart(3, '0'),
            binanceOrigin: catalog.apiOrigin, cycles,
        });
    }
    return { ...manifest, coins };
}
async function fetchDays(coin, params, fetcher, signal) {
    const url = new URL('/api/v3/klines', coin.binanceOrigin);
    const query = new URLSearchParams({ symbol: coin.symbol + 'USDT', interval: '1d' });
    for (const [name, value] of Object.entries(params))
        query.set(name, String(value));
    url.search = query.toString();
    const timeout = AbortSignal.timeout(12000);
    const res = await fetcher(url, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    if (!res.ok)
        throw new Error(`Binance HTTP ${res.status}`);
    const rows = await res.json();
    if (!Array.isArray(rows))
        throw new Error('Invalid daily candles');
    return rows;
}
function parseDay(row) {
    if (!Array.isArray(row))
        return null;
    const [time, open, high, low, close] = row.slice(0, 5).map(Number);
    if (!Number.isSafeInteger(time) || time <= 0 || time % day !== 0 || time > 8.64e15 ||
        ![open, high, low, close].every(value => Number.isFinite(value) && value > 0) ||
        low > Math.min(open, close) || high < Math.max(open, close))
        return null;
    return { date: new Date(time).toISOString().slice(0, 10), open, high, low, close };
}
export async function loadBinancePrices(coin, signal, fetcher = fetch) {
    const rows = await fetchDays(coin, { limit: 90 }, fetcher, signal);
    return rows.map(parseDay).filter(candle => candle !== null);
}
export async function loadBinanceCycle(coin, cycleNumber, fetcher = fetch) {
    const template = coin.cycles.find(c => Number(c.cycle_number) === Number(cycleNumber));
    if (!template)
        throw new Error('Unknown cycle');
    const start = Date.parse(template.peak_date);
    const endTime = template.next_peak_date ? Date.parse(template.next_peak_date) - 1 : Date.now();
    const data = [];
    let base = null;
    let cursor = start;
    while (cursor <= endTime) {
        const rows = await fetchDays(coin, { startTime: cursor, endTime, limit: pageSize }, fetcher);
        const previous = cursor;
        for (const row of rows) {
            const candle = parseDay(row);
            if (!candle)
                continue;
            const time = Date.parse(candle.date);
            if (time < cursor || time > endTime)
                continue;
            const first = base ?? (base = candle.close);
            const rate = (price) => Number((price / first * 100).toFixed(4));
            data.push({
                x: (time - start) / day, date: candle.date,
                close: rate(candle.close), high: rate(candle.high), low: rate(candle.low),
            });
            cursor = time + day;
        }
        if (rows.length < pageSize)
            break;
        if (cursor === previous)
            throw new Error('Binance returned a repeated or invalid page');
    }
    // A later listing starts on its actual day, with its own first close as 100.
    const label = data[0]?.x > 0 ? ' · First close = 100' : '';
    return {
        ...template, cycle_name: (template.cycle_name ?? `Cycle ${cycleNumber}`) + label, peak_price: base, data,
        box_zones: [], prediction_paths: { bull: [], bear: [] }, peak_predictions: [],
        sub_boxes: [], sub_box_candidates: [],
    };
}
