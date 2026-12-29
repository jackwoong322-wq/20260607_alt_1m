// UI interactions: coin list, buttons, search, toggles
// Web version of 01_pairUSDT/templates/chart-ui.ts, with Binance numbers and favorites.
// The 033 HTML chart uses the shared version, so apply shared changes to both files.
import { chartState } from './chart-logic.js';
import { CYCLE_COLORS } from './chart-logic.js';
import { drawChart } from './chart-draw.js';
import { ensureSelectionLoaded, findManifestCycle, getDashboardManifest, getCycleDisplayName, getCycleStatus, getManifestCoins, isCycleAvailable, } from './chart-lazy-load.js';
import { isFavorite, setFavoritesOnly, showsFavoritesOnly, toggleFavorite } from '../coin-favorites.mjs';
/** 매니페스트 + 이미 로드된 ALL_DATA에서 사이클 번호만 모음 (가짜 1~5 폴백 없음) */
function collectCycleNumbersForCoin(coinId) {
    const nums = new Set();
    const manifestCoin = getManifestCoins().find((c) => c.coin_id === coinId);
    for (const c of manifestCoin?.cycles || []) {
        const n = Number(c.cycle_number);
        if (Number.isFinite(n) && n > 0)
            nums.add(n);
    }
    const coinData = ALL_DATA?.[coinId];
    for (const c of coinData?.cycles || []) {
        const n = Number(c.cycle_number);
        if (Number.isFinite(n) && n > 0)
            nums.add(n);
    }
    return nums;
}
// ── Coin List UI ──────────────────────────────────────
/** Selected coins come first, in the order they were picked. The rest keep their order. */
function selectedFirst(coins) {
    const position = (coin) => {
        const index = chartState.selectedCoins.indexOf(coin.coin_id);
        return index < 0 ? chartState.selectedCoins.length : index;
    };
    return [...coins].sort((a, b) => position(a) - position(b));
}
function refreshCoinList() {
    const list = document.getElementById('coinList');
    const input = document.getElementById('searchInput');
    const scrollTop = list?.scrollTop ?? 0;
    buildCoinList(input?.value ?? '');
    if (list)
        list.scrollTop = scrollTop;
}
export function buildCoinList(filter = '') {
    const el = document.getElementById('coinList');
    if (!el)
        return;
    el.innerHTML = '';
    const query = filter.trim().toLowerCase();
    const number = /^#?b\d+$/i.test(query) ? query.replace(/^#?b/, '#B') : null;
    const favoritesOnly = showsFavoritesOnly();
    document.getElementById('allCoinsView')?.setAttribute('aria-pressed', String(!favoritesOnly));
    document.getElementById('favoriteCoinsView')?.setAttribute('aria-pressed', String(favoritesOnly));
    // Selected coins stay listed so they can always be removed from the chart.
    const coins = getManifestCoins().filter((d) => (!favoritesOnly || isFavorite(d) || chartState.selectedCoins.includes(d.coin_id)) && ((d.symbol || '').toLowerCase().includes(query) ||
        (d.name || '').toLowerCase().includes(query) ||
        (number && d.binanceNumber?.startsWith(number))));
    selectedFirst(coins).forEach((d) => {
        const id = d.coin_id;
        const sel = chartState.selectedCoins.includes(id);
        const div = document.createElement('div');
        div.className = 'coin-item' + (sel ? ' checked active' : '');
        div.dataset.id = id;
        div.innerHTML = `
      <div class="coin-check">
        <svg width="8" height="8" viewBox="0 0 8 8">
          <polyline points="1,4 3,6 7,2" fill="none" stroke="#080c14" stroke-width="1.5"/>
        </svg>
      </div>
      <span class="coin-rank"></span>
      <span class="coin-symbol"></span>
      <span class="coin-name"></span>
      <button type="button" class="coin-star"></button>
    `;
        const star = div.querySelector('.coin-star');
        star.textContent = isFavorite(d) ? '★' : '☆';
        star.setAttribute('aria-label', `Favorite ${d.symbol}`);
        star.setAttribute('aria-pressed', String(isFavorite(d)));
        star.onclick = (event) => {
            event.stopPropagation(); // Starring a coin must not select it.
            toggleFavorite(d);
            refreshCoinList();
            // The rows were rebuilt, so return the focus for keyboard users.
            const row = [...el.children].find((item) => item.dataset.id === id);
            (row?.querySelector('.coin-star') ?? document.getElementById('favoriteCoinsView'))?.focus({ preventScroll: true });
        };
        // Names come from outside sources, so insert them as text only.
        div.querySelector('.coin-rank').textContent = d.binanceNumber ?? '#' + (d.rank || '?');
        div.querySelector('.coin-symbol').textContent = d.symbol ?? '';
        div.querySelector('.coin-name').textContent = d.binanceOrigin ? 'USDT' : d.name ?? '';
        div.onclick = () => {
            void toggleCoin(id);
        };
        el.appendChild(div);
    });
    const hint = favoritesOnly && !query && !coins.some(isFavorite)
        ? 'Tap ☆ next to a coin in ALL to add it here.'
        : coins.length ? '' : 'No coins found.';
    if (hint) {
        const message = document.createElement('div');
        message.className = 'coin-list-empty';
        message.textContent = hint;
        el.appendChild(message);
    }
}
async function loadActiveCyclesForSelection() {
    buildCycleToggles(); // Picks a cycle these coins have, so it must run before loading.
    const loading = ensureSelectionLoaded([...chartState.selectedCoins], [...chartState.activeCycles]);
    buildCycleToggles();
    await loading;
    buildCycleToggles();
    drawChart();
}
async function toggleCoin(id) {
    const idx = chartState.selectedCoins.indexOf(id);
    if (idx >= 0) {
        // 최소 1개 코인은 항상 선택 상태 유지 (마지막 코인은 해제 불가)
        if (chartState.selectedCoins.length === 1) {
            return;
        }
        chartState.selectedCoins.splice(idx, 1);
    }
    else {
        chartState.selectedCoins.push(id);
    }
    refreshCoinList();
    await loadActiveCyclesForSelection();
}
function clearAll() {
    chartState.selectedCoins = [];
    const input = document.getElementById('searchInput');
    buildCoinList(input?.value ?? '');
    drawChart();
}
// ── Cycle Toggles UI ──────────────────────────────────
export function buildCycleToggles() {
    const el = document.getElementById('cycleToggles');
    if (!el)
        return;
    el.innerHTML = '';
    const cycleNums = new Set();
    chartState.selectedCoins.forEach((id) => {
        collectCycleNumbersForCoin(id).forEach((n) => cycleNums.add(n));
    });
    // activeCycles 에 현재 표시 가능한 사이클이 하나도 없으면
    // 가장 최신 사이클(최대 cycle 번호)을 기본 선택으로 설정
    const hasActiveInView = Array.from(cycleNums).some((n) => chartState.activeCycles.has(n));
    if (cycleNums.size > 0 && !hasActiveInView) {
        const maxCycle = Math.max(...Array.from(cycleNums));
        chartState.activeCycles = new Set([maxCycle]);
    }
    [...cycleNums].sort((a, b) => a - b).forEach((n) => {
        const col = CYCLE_COLORS[n] || CYCLE_COLORS[1];
        let name = `CYCLE ${n}`;
        for (const id of chartState.selectedCoins) {
            const found = findManifestCycle(id, n);
            if (found) {
                name = getCycleDisplayName(id, n).toUpperCase();
                break;
            }
        }
        const btn = document.createElement('button');
        btn.className = 'cycle-btn';
        const active = chartState.activeCycles.has(n);
        const statuses = chartState.selectedCoins.map((coinId) => ({
            available: isCycleAvailable(coinId, n),
            status: getCycleStatus(coinId, n),
        }));
        const hasUnavailable = statuses.some((item) => !item.available);
        const hasLoading = statuses.some((item) => item.status === 'loading');
        const hasError = statuses.some((item) => item.status === 'error');
        const allEmpty = statuses.length > 0 &&
            statuses.every((item) => !item.available || item.status === 'empty');
        const allLoaded = statuses.length > 0 &&
            statuses.every((item) => !item.available ||
                item.status === 'loaded' ||
                item.status === 'empty');
        btn.style.cssText = active
            ? `border-color:${col.main};color:${col.main};background:${col.band}`
            : 'border-color:#1e2d45;color:#4a6080;background:transparent';
        if (hasUnavailable) {
            btn.style.opacity = '0.45';
        }
        if (hasError) {
            btn.style.borderColor = '#ff4466';
            btn.style.color = '#ff92aa';
        }
        else if (hasLoading) {
            btn.style.borderColor = '#FFB800';
            btn.style.color = '#FFB800';
        }
        else if (allEmpty) {
            btn.style.borderColor = '#4a6080';
            btn.style.color = '#6882a7';
        }
        else if (allLoaded && !active) {
            btn.style.borderColor = '#2d4a68';
        }
        btn.textContent = hasLoading
            ? `${name} LOADING`
            : hasError
                ? `${name} ERROR`
                : allEmpty
                    ? `${name} EMPTY`
                    : name;
        btn.onclick = () => {
            if (chartState.activeCycles.has(n))
                chartState.activeCycles.delete(n);
            else
                chartState.activeCycles.add(n);
            void loadActiveCyclesForSelection();
        };
        el.appendChild(btn);
    });
}
window.buildCycleToggles = buildCycleToggles;
export function toggleShowDropdown() {
    const menu = document.getElementById('showDropdownMenu');
    if (menu) {
        menu.classList.toggle('show');
    }
}
function syncCheckboxStates() {
    const chkRange = document.getElementById('chkRange');
    if (chkRange)
        chkRange.checked = Boolean(chartState.showHighLow);
    const chkBox = document.getElementById('chkBox');
    if (chkBox)
        chkBox.checked = Boolean(chartState.showBoxZone);
    const chkBearBull = document.getElementById('chkBearBull');
    if (chkBearBull)
        chkBearBull.checked = Boolean(chartState.showPrediction);
    const chkExtended = document.getElementById('chkExtendedForecast');
    if (chkExtended) {
        chkExtended.checked = Boolean(chartState.showExtendedForecast);
        chkExtended.disabled = !chartState.showPrediction;
    }
    const chkSubBox = document.getElementById('chkSubBox');
    if (chkSubBox)
        chkSubBox.checked = Boolean(chartState.showSubBox);
    const chkBB = document.getElementById('chkBB');
    if (chkBB)
        chkBB.checked = Boolean(chartState.showBB);
    // 하위 호환: 기존 버튼 스타일도 있으면 동기화
    const rangeBtn = document.getElementById('toggleRange');
    if (rangeBtn) {
        rangeBtn.style.cssText = chartState.showHighLow
            ? 'border-color:#00d4ff;color:#00d4ff;background:rgba(0,212,255,0.1)'
            : 'border-color:#4a6080;color:#4a6080;';
    }
    const boxBtn = document.getElementById('toggleBox');
    if (boxBtn) {
        boxBtn.style.cssText = chartState.showBoxZone
            ? 'border-color:#FFB800;color:#FFB800;background:rgba(255,184,0,0.1)'
            : 'border-color:#4a6080;color:#4a6080;';
    }
    const predBtn = document.getElementById('toggleBearBull');
    if (predBtn) {
        predBtn.style.cssText = chartState.showPrediction
            ? 'border-color:#ff6bb5;color:#ff6bb5;background:rgba(255,107,181,0.1)'
            : 'border-color:#4a6080;color:#4a6080;';
    }
    const subBoxBtn = document.getElementById('toggleSubBox');
    if (subBoxBtn) {
        subBoxBtn.style.cssText = chartState.showSubBox
            ? 'border-color:#00d4ff;color:#00d4ff;background:rgba(0,212,255,0.10)'
            : 'border-color:#4a6080;color:#4a6080;';
    }
    const bbBtn = document.getElementById('toggleBB');
    if (bbBtn) {
        bbBtn.style.cssText = chartState.showBB
            ? 'border-color:#a78bfa;color:#d8ccff;background:rgba(167,139,250,0.12)'
            : 'border-color:#4a6080;color:#4a6080;';
    }
    updateExtendedForecastButton();
}
function toggleHighLow() {
    const chk = document.getElementById('chkRange');
    chartState.showHighLow = chk ? chk.checked : !chartState.showHighLow;
    syncCheckboxStates();
    drawChart();
}
function toggleBoxZone() {
    const chk = document.getElementById('chkBox');
    chartState.showBoxZone = chk ? chk.checked : !chartState.showBoxZone;
    syncCheckboxStates();
    drawChart();
}
function toggleBearBull() {
    const chk = document.getElementById('chkBearBull');
    chartState.showPrediction = chk ? chk.checked : !chartState.showPrediction;
    if (!chartState.showPrediction) {
        chartState.showExtendedForecast = false;
    }
    syncCheckboxStates();
    drawChart();
}
function updateExtendedForecastButton() {
    const btn = document.getElementById('toggleExtendedForecast');
    if (!btn)
        return;
    btn.disabled = !chartState.showPrediction;
    btn.style.cssText =
        chartState.showPrediction && chartState.showExtendedForecast
            ? 'border-color:#a78bfa;color:#d8ccff;background:rgba(167,139,250,0.12)'
            : chartState.showPrediction
                ? 'border-color:#4a6080;color:#4a6080;'
                : 'border-color:#26364f;color:#344966;opacity:0.55;';
}
function toggleExtendedForecast() {
    if (!chartState.showPrediction)
        return;
    const chk = document.getElementById('chkExtendedForecast');
    chartState.showExtendedForecast = chk ? chk.checked : !chartState.showExtendedForecast;
    syncCheckboxStates();
    drawChart();
}
function toggleSubBox() {
    const chk = document.getElementById('chkSubBox');
    chartState.showSubBox = chk ? chk.checked : !chartState.showSubBox;
    syncCheckboxStates();
    drawChart();
}
function toggleBB() {
    const chk = document.getElementById('chkBB');
    chartState.showBB = chk ? chk.checked : !chartState.showBB;
    syncCheckboxStates();
    drawChart();
}
// ── Defaults & Bottom Override UI ─────────────────────
export function initDefaults() {
    const manifest = getDashboardManifest() || {};
    if (typeof manifest.default_coin_id === 'string' &&
        getManifestCoins().some((coin) => coin.coin_id === manifest.default_coin_id)) {
        chartState.selectedCoins = [manifest.default_coin_id];
    }
    // Number(null) is 0, so a missing default must be ruled out first.
    if (manifest.default_cycle_number != null && Number.isFinite(Number(manifest.default_cycle_number))) {
        chartState.activeCycles = new Set([Number(manifest.default_cycle_number)]);
    }
    else {
        // 기본 코인: BTC 자동 선택 (이미 selectedCoins 에 세팅되어 있음)
        // 기본 사이클: CURRENT / 최신 사이클을 포함해 존재하는 사이클 중 최대 번호를 활성화
        const allCycleNums = new Set();
        getManifestCoins().forEach((coin) => {
            (coin.cycles || []).forEach((c) => allCycleNums.add(Number(c.cycle_number)));
        });
        if (allCycleNums.size > 0) {
            const maxCycle = Math.max(...Array.from(allCycleNums.values()));
            chartState.activeCycles = new Set([maxCycle]);
        }
    }
    // Checkbox 및 버튼 UI 상태 동기화
    syncCheckboxStates();
}
// ── Wire DOM events & expose toggles for onclick ───────
const searchInput = document.getElementById('searchInput');
if (searchInput) {
    searchInput.addEventListener('input', (e) => {
        const target = e.target;
        buildCoinList(target?.value ?? '');
        document.getElementById('coinList').scrollTop = 0;
    });
}
for (const [id, favoritesOnly] of [['allCoinsView', false], ['favoriteCoinsView', true]]) {
    document.getElementById(id)?.addEventListener('click', () => {
        setFavoritesOnly(favoritesOnly);
        buildCoinList(searchInput?.value ?? '');
        document.getElementById('coinList').scrollTop = 0;
    });
}
// Close dropdown on outside click
if (typeof window !== 'undefined') {
    window.addEventListener('click', (e) => {
        const container = document.getElementById('showDropdownContainer');
        if (container && !container.contains(e.target)) {
            const menu = document.getElementById('showDropdownMenu');
            if (menu && menu.classList.contains('show')) {
                menu.classList.remove('show');
            }
        }
    });
}
window.toggleShowDropdown = toggleShowDropdown;
window.syncCheckboxStates = syncCheckboxStates;
window.toggleHighLow = toggleHighLow;
window.toggleBoxZone = toggleBoxZone;
window.toggleBearBull = toggleBearBull;
window.toggleExtendedForecast = toggleExtendedForecast;
window.toggleSubBox = toggleSubBox;
window.toggleBB = toggleBB;
