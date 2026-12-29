// Legend & stats bar rendering
import { chartState } from './chart-logic.js';
import { escapeHtml } from './chart-series-helpers.js';
import { findManifestCoin, getCycleDisplayName, getCycleStatus, } from './chart-lazy-load.js';
// ── Legend ────────────────────────────────────────────
export function updateLegend(items) {
    const el = document.getElementById('legend');
    if (!el)
        return;
    if (items.length === 0) {
        el.style.display = 'none';
        return;
    }
    el.style.display = 'block';
    const singleCoin = chartState.selectedCoins.length === 1 ? ALL_DATA[chartState.selectedCoins[0]] : null;
    const coinLabel = singleCoin
        ? (singleCoin.symbol || '') + '/USDT'
        : `${chartState.selectedCoins.length} COINS`;
    const isBtcSingle = singleCoin && (singleCoin.symbol || '').toUpperCase() === 'BTC';
    const btcNote = isBtcSingle
        ? '<div style="font-size:9px;color:#4a6080;letter-spacing:0.5px;margin-top:2px;">Based on BTC Historical Data Only</div>'
        : '';
    el.innerHTML =
        `<div class="legend-title">${escapeHtml(coinLabel)}</div>${btcNote}` +
            items
                .map((i) => `
      <div class="legend-item">
        <div class="legend-dot" style="background:${i.color}"></div>
        <div>
          <div>${escapeHtml(i.label)}${i.isCurr
                ? ' <span style="color:#FFB800;font-size:9px">●LIVE</span>'
                : ''}</div>
          <div class="legend-info">Peak: ${escapeHtml(i.peak)}</div>
        </div>
      </div>
    `)
                .join('') +
            `<div class="legend-item"><span style="font-size:12px">🟡</span><div><div>Bull 예측 (점선)</div><div class="legend-info">노란색</div></div></div>` +
            `<div class="legend-item"><span style="font-size:12px">🔴</span><div><div>Bear 예측 (점선)</div><div class="legend-info">빨간색</div></div></div>`;
}
// ── Stats Bar ─────────────────────────────────────────
export function updateStats() {
    const el = document.getElementById('statsBar');
    if (!el)
        return;
    if (chartState.selectedCoins.length !== 1) {
        el.innerHTML = '';
        return;
    }
    const coinData = ALL_DATA[chartState.selectedCoins[0]];
    const manifestCoin = findManifestCoin(chartState.selectedCoins[0]);
    if (!coinData && !manifestCoin)
        return;
    let html = '';
    const cycles = manifestCoin?.cycles || coinData?.cycles || [];
    cycles.forEach((manifestCycle) => {
        const cycleNumber = Number(manifestCycle.cycle_number);
        if (!chartState.activeCycles.has(cycleNumber))
            return;
        const cycle = (coinData?.cycles || []).find((item) => Number(item.cycle_number) === cycleNumber);
        const status = getCycleStatus(chartState.selectedCoins[0], cycleNumber);
        const statusText = status === 'loading'
            ? 'Loading cycle data'
            : status === 'error'
                ? 'Failed to load cycle data'
                : status === 'empty'
                    ? 'No data for selected cycle'
                    : 'Cycle data not loaded';
        if (status !== 'loaded') {
            html += `
      <div class="stat-item">
        <div class="stat-label">${escapeHtml(getCycleDisplayName(chartState.selectedCoins[0], cycleNumber).toUpperCase())}</div>
        <div class="stat-label" style="margin-top:2px">${statusText}</div>
      </div>
      `;
            return;
        }
        if (!cycle.data || cycle.data.length === 0) {
            html += `
      <div class="stat-item">
        <div class="stat-label">${escapeHtml((cycle.cycle_name || '').toUpperCase())}</div>
        <div class="stat-label" style="margin-top:2px">Peak: ${escapeHtml(cycle.peak_date || '-')}</div>
      </div>
      <div class="stat-item"><div class="stat-label">실측 가격 데이터 없음</div></div>
      `;
            return;
        }
        const minRate = Math.min(...cycle.data.map((d) => d.close));
        const minDay = cycle.data.find((d) => d.close === minRate)?.x ?? '-';
        const maxDays = cycle.data[cycle.data.length - 1]?.x ?? '-';
        const lastRate = cycle.data[cycle.data.length - 1]?.close ?? 0;
        const isDown = lastRate < 100;
        html += `
      <div class="stat-item">
        <div class="stat-label">${escapeHtml((cycle.cycle_name || `Cycle ${cycleNumber}`).toUpperCase())}</div>
        <div class="stat-label" style="margin-top:2px">Peak: ${escapeHtml(cycle.peak_date)}</div>
      </div>
      <div class="stat-item">
        <div class="stat-label">BOTTOM</div>
        <div class="stat-value down">${minRate.toFixed(1)}%</div>
        <div class="stat-label">day ${minDay}</div>
      </div>
      <div class="stat-item">
        <div class="stat-label">DURATION</div>
        <div class="stat-value">${maxDays}d</div>
      </div>
      <div class="stat-item">
        <div class="stat-label">CURRENT</div>
        <div class="stat-value ${isDown ? 'down' : 'up'}">${lastRate.toFixed(1)}%</div>
      </div>
    `;
    });
    el.innerHTML = html;
}
