// Puts one fault at a time into the scripts the browser receives. The named scenario must then fail.
import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { scenarios } from './scenarios'

test.use({ screenshot: 'off' })

type Fault = [scenario: string, file: string, from: string, to: string]
const faults: Fault[] = [
  ['S-01', 'dist/chart-draw.js', 'updateLegend(legendItems);', 'updateLegend([]);'],
  ['S-03', 'dist/chart-render-legend-stats.js', 'const minRate = Math.min(', 'const minRate = Math.max('],
  ['C-01', 'coin-menu-toggle.mjs', 'button.focus();', ''],
  ['C-02', 'dist/chart-ui.js', "(d.name || '').toLowerCase().includes(query)", 'false'],
  ['C-03', 'dist/chart-ui.js', "query.replace(/^#?b/, '#B')", 'query'],
  ['C-04', 'dist/chart-ui.js', "'No coins found.'", "''"],
  ['C-05', 'dist/chart-ui.js', 'selectedFirst(coins).forEach', 'coins.forEach'],
  ['C-06', 'dist/chart-ui.js', 'chartState.selectedCoins.length === 1', 'false'],
  ['C-07', 'dist/chart-ui.js', 'chartState.selectedCoins.splice(idx, 1);', 'chartState.selectedCoins.pop();'],
  ['C-08', 'binance-menu.mjs', 'price / first * 100', 'price / first * 101'],
  ['C-09', 'coin-favorites.mjs', 'write(favoritesKey, [...favorites]);', ''],
  ['C-09', 'dist/chart-ui.js', 'event.stopPropagation();', ''],
  ['C-10', 'dist/chart-ui.js', '!coins.some(isFavorite)', 'false'],
  ['C-11', 'dist/chart-draw.js', 'state.selectedCoins.forEach((coinId, coinIdx) =>', 'Object.keys(ALL_DATA).forEach((coinId, coinIdx) =>'],
  ['Y-01', 'dist/chart-draw.js', 'if (!state.activeCycles.has(cycleNum))', 'if (false)'],
  ['Y-02', 'dist/chart-ui.js', 'const maxCycle = Math.max(...Array.from(cycleNums));', 'const maxCycle = Math.min(...Array.from(cycleNums));'],
  ['O-01', 'dist/chart-ui.js', "menu.classList.remove('show');", ''],
  ['O-02', 'dist/chart-ui.js', 'chartState.showBoxZone = chk ? chk.checked : !chartState.showBoxZone;', 'chartState.showBoxZone = true;'],
  ['O-02', 'dist/chart-draw.js', 'if (state.showBoxZone)', 'if (true)'],
  ['O-03', 'dist/chart-ui.js', 'chartState.showExtendedForecast = false;', ''],
  ['O-04', 'dist/chart-draw.js', 'if (state.showBB)', 'if (false)'],
  ['T-01', 'dist/chart-render-tooltip.js', 'r.val.toFixed(2)', '(r.val + 1).toFixed(2)'],
  ['V-01', 'dist/chart-render-overlays.js', 'boxRight !== null && boxRight < 0', 'false'],
  ['V-01', 'chart-v2.css', '.overlay-marks {', '.overlay-marks { overflow: visible;'],
  ['V-02', 'dist/chart-render-overlays.js', 'if (top + tooltipHeight > rect.height)', 'if (false)'],
  ['V-03', 'dist/chart-render-overlays.js', "crowded ? '28px' : '8px'", "'8px'"],
  ['P-01', 'dist/chart-series-prediction.js', 'value', 'valuee'],
  ['M-01', 'chart-v2.css', '.header {', '.header { min-width: 420px;'],
  ['M-06', 'chart-v2.css', '.header {', '.header { min-width: 380px;'],
  ['M-02', 'mobile-chart-controls.mjs', 'parent.insertBefore(panel, next);', ';'],
  ['M-03', 'mobile-price-chart.mjs', '.slice(-90)', '.slice(0, -1)'],
  ['M-04', 'mobile-price-chart.mjs', "coinSelect.addEventListener('change', refreshPrice);", ''],
  ['M-05', 'mobile-price-chart.mjs', '!phone.matches && !pricePanel.hidden', 'false'],
  ['M-07', 'mobile-price-chart.mjs', '(priceView ? priceTab : cycleTab).focus();', ''],
  ['M-08', 'dist/chart-render-overlays.js', 'x + gap + width > overlayWidth', 'false'],
  ['F-05', 'dist/chart-lazy-load.js', "console.warn('Binance catalog unavailable', error);", 'throw error;'],
  ['F-06', 'dist/chart-ui.js', '`${name} ERROR`', 'name'],
  ['F-07', 'dist/chart-lazy-load.js', 'Promise.allSettled(', 'Promise.all('],
  ['F-08', 'mobile-price-chart.mjs', "showStatus('Unable to load prices.', true);", "showStatus('Unable to load prices.');"],
  ['F-09', 'mobile-price-chart.mjs', 'if (!points.length)', 'if (false)'],
  ['F-10', 'coin-favorites.mjs', 'return fallback;', "throw new Error('stored');"],
  ['F-11', 'dist/chart-ui.js', "div.querySelector('.coin-name').textContent =", "div.querySelector('.coin-name').innerHTML ="],
  ['F-11', 'dist/chart-render-legend-stats.js', '${escapeHtml(i.label)}', '${i.label}'],
  ['F-11', 'dist/chart-render-tooltip.js', '${escapeHtml(label)}', '${label}'],
  ['F-12', 'mobile-price-chart.mjs', 'request?.abort();', ''],
]
// The page around the chart is bundled, so these faults go into the bundle.
const bundleFaults: Fault[] = [
  ['S-02', '', 'Preparing the chart workspace', ''],
  ['F-01', '', 'Unable to load the analyzer', ''],
  ['F-02', '', 'new Error("Dashboard data timed out")', 'new Error("")'],
  ['F-03', '', 'onClick:()=>window.location.reload()', 'onClick:()=>{}'],
  ['F-04', '', 'children:"Retry"', 'children:""'],
  ['Y-03', '', 's.length<n))break', '1))break'],
]

async function inject(page: Page, [, file, from, to]: Fault) {
  const applied = { count: 0 }
  await page.route((url) => (file ? url.pathname === `/legacy/${file}` : /^\/assets\/index-.*\.js$/.test(url.pathname)), async (route) => {
    const response = await route.fetch()
    const body = await response.text()
    applied.count += body.split(from).length - 1
    await route.fulfill({ response, body: body.replace(from, () => to) })
  })
  return applied
}

for (const phone of [false, true]) {
  test.describe(phone ? '모바일 결함' : 'PC 결함', () => {
    if (phone) test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
    for (const fault of [...faults, ...bundleFaults]) {
      const [id, file, from, to] = fault
      const scenario = scenarios[id]
      if (Boolean(scenario.phone) !== phone) continue
      test(`${id} ${file || 'bundle'}: ${from.slice(0, 50)} -> ${to.slice(0, 40)}`, async ({ page }) => {
        const errors: string[] = []
        page.on('pageerror', (error) => errors.push(error.message))
        page.setDefaultTimeout(8_000)
        const applied = await inject(page, fault)
        const outcome = await scenario.run(page).then(() => (errors.length ? 'script error' : 'passed'), (error) => String(error.message).split('\n')[0])
        expect(applied.count, 'the fault must be in the page').toBeGreaterThan(0)
        expect(outcome, 'the scenario must notice the fault').not.toBe('passed')
        test.info().annotations.push({ type: 'noticed', description: outcome })
      })
    }
  })
}
