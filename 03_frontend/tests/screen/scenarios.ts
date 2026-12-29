// The scenarios of 문서/20261230_화면_테스트_사양서_대시보드.md, by the numbers used there.
import { expect, test } from '@playwright/test'
import type { Page, Route } from '@playwright/test'

type Scenario = { title: string; phone?: boolean; run: (page: Page) => Promise<void> }
type Row = Record<string, any>

const shell = 'iframe[title="ALT/BTC Cycle Analyzer"]'
const view = (page: Page) => page.frameLocator(shell)
const at = (page: Page, selector: string) => view(page).locator(selector)
const coin = (page: Page, id: string) => at(page, `.coin-item[data-id="${id}"]`)
const shellFrame = (page: Page) => page.frames().find((f) => f.parentFrame() === page.mainFrame())!
const cycleButtons = (page: Page) => at(page, '#cycleToggles button')

/** What the cycle chart draws now. */
async function chart(page: Page) {
  return shellFrame(page).evaluate(async () => {
    const { chartState } = await import('/legacy/dist/chart-logic.js' as string)
    const keys = Object.keys(chartState.seriesMap)
    return {
      coins: chartState.selectedCoins as string[],
      cycles: [...chartState.activeCycles].map(Number).sort((a: number, b: number) => a - b),
      series: keys.length,
      lines: keys.filter((key) => key.endsWith('_close')),
      points: Object.fromEntries(keys.filter((key) => key.endsWith('_close')).map((key) =>
        [key, chartState.seriesMap[key].data().filter((p: any) => p.value != null).map((p: any) => [Number(p.time), p.value])])) as Record<string, [number, number][]>,
    }
  })
}
const lines = async (page: Page) => (await chart(page)).lines.sort()

/** Rows straight from the database, with the public key the page itself uses. */
let access: { origin: string; apikey: string } | undefined
async function db(page: Page, query: string): Promise<Row[]> {
  const res = await fetch(`${access!.origin}/rest/v1/${query}`, { headers: { apikey: access!.apikey } })
  expect(res.status, query).toBe(200)
  return res.json() as Promise<Row[]>
}
const daily = (page: Page, id: string, cycle: number) =>
  db(page, `alt_cycle_data?coin_id=eq.${id}&cycle_number=eq.${cycle}&select=days_since_peak,close_rate,high_rate,low_rate&order=days_since_peak.desc&limit=1000`)
const lastClose = async (page: Page, id: string) => (await db(page, `ohlcv?coin_id=eq.${id}&select=close&order=date.desc&limit=1`))[0].close

async function open(page: Page) {
  page.on('request', (request) => {
    const apikey = request.headers().apikey
    if (apikey) access ??= { origin: new URL(request.url()).origin, apikey }
  })
  // Remember the candles given to the price chart, which the page does not expose.
  await page.addInitScript(() => {
    let library: any
    Object.defineProperty(window, 'LightweightCharts', {
      configurable: true,
      get: () => library,
      set: (value) => {
        library = { ...value, createChart: (...args: any[]) => {
          const made = value.createChart(...args)
          const add = made.addCandlestickSeries.bind(made)
          made.addCandlestickSeries = (options: any) => {
            const series = add(options)
            const setData = series.setData.bind(series)
            series.setData = (data: any[]) => { (window as any).candles = data; setData(data) }
            return series
          }
          return made
        } }
      },
    })
  })
  await page.goto('/')
}
async function ready(page: Page) {
  await expect(at(page, '#priceViewTab')).toBeEnabled({ timeout: 25_000 })
  await expect.poll(async () => (await lines(page)).length).toBeGreaterThan(0)
}
async function start(page: Page) {
  await open(page)
  await ready(page)
}
const candles = (page: Page) => shellFrame(page).evaluate(() => (window as any).candles ?? []) as Promise<Row[]>
const openCoins = (page: Page) => at(page, '#toggleCoinMenu').click()
const search = (page: Page, text: string) => at(page, '#searchInput').fill(text)
const symbols = (page: Page) => at(page, '.coin-item .coin-symbol').allTextContents()
async function option(page: Page, id: string, on: boolean) {
  if (!(await at(page, '#showDropdownMenu').isVisible())) await at(page, '#showDropdownBtn').click()
  await at(page, id).setChecked(on)
}
async function names(page: Page) {
  return { btc: 'bitcoin', eth: (await db(page, 'coins?symbol=ilike.eth&select=id'))[0].id as string }
}
/** The last coin of the database list that has the cycle shown first. */
async function lastCoin(page: Page) {
  const [cycle] = (await chart(page)).cycles
  const having = new Set((await db(page, `alt_cycle_summary?cycle_number=eq.${cycle}&select=coin_id`)).map((r) => r.coin_id))
  return (await db(page, 'coins?select=id,symbol,rank&order=rank.desc')).find((c) => having.has(c.id))!
}

const isData = (url: URL) => url.pathname.startsWith('/rest/v1/')
const isTable = (table: string, ...parts: string[]) => (url: URL) =>
  url.pathname === `/rest/v1/${table}` && parts.every((part) => url.search.includes(part))
const broken = (route: Route) => route.fulfill({ status: 500, headers: { 'access-control-allow-origin': '*' }, json: { message: 'stopped' } })
async function change(route: Route, edit: (rows: Row[]) => Row[]) {
  const response = await route.fetch()
  await route.fulfill({ response, json: edit(await response.json()) })
}
async function failedStart(page: Page) {
  await expect(page.getByText('Unable to load the analyzer')).toBeVisible({ timeout: 25_000 })
  await expect(page.getByRole('button', { name: 'Retry' })).toBeVisible()
  await expect(page.locator(shell)).toHaveCount(0)
}

/** Nothing to scroll sideways, and every main button is whole and large enough to touch. Overflow is clipped, so both are needed. */
async function fits(page: Page, width: number) {
  await expect.poll(() => at(page, 'html').evaluate((html) => html.ownerDocument.defaultView!.innerWidth)).toBeLessThanOrEqual(width)
  expect(await at(page, 'html').evaluate((html) => html.scrollWidth), `${width}px`).toBeLessThanOrEqual(width)
  for (const id of ['#cycleViewTab', '#priceViewTab', '#openMobileChartControls']) {
    await expect(at(page, id)).toBeVisible()
    const box = (await at(page, id).boundingBox())!
    expect(box.x, `${id} ${width}px`).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width, `${id} ${width}px`).toBeLessThanOrEqual(width)
    expect(box.height, id).toBeGreaterThanOrEqual(44)
  }
}

export const scenarios: Record<string, Scenario> = {
  'S-01': { title: '첫 화면은 BTC의 현재 사이클이다', async run(page) {
    await start(page)
    const newest = (await db(page, 'alt_cycle_summary?coin_id=eq.bitcoin&select=cycle_number&order=cycle_number.desc&limit=1'))[0].cycle_number
    const now = await chart(page)
    expect([now.coins, now.cycles, now.lines]).toEqual([['bitcoin'], [newest], [`bitcoin_${newest}_close`]])
    await expect(at(page, '.legend-title')).toHaveText('BTC/USDT')
    await expect(at(page, '#sampleNotice')).toBeHidden()
    await expect(at(page, '#coinMenu')).toBeHidden()
  } },
  'S-02': { title: '자료가 오기 전에는 준비 중 화면이다', async run(page) {
    let release = () => {}
    const held = new Promise<void>((resolve) => { release = resolve })
    await page.route(isData, async (route) => { await held; await route.continue() })
    await open(page)
    await expect(page.getByText('Preparing the chart workspace')).toBeVisible()
    release()
    await ready(page)
    await expect(page.getByText('Preparing the chart workspace')).toHaveCount(0)
  } },
  'S-03': { title: '하단 통계는 DB로 계산한 값과 같다', async run(page) {
    await start(page)
    const [cycle] = (await chart(page)).cycles
    const rows = await daily(page, 'bitcoin', cycle)
    const low = rows.reduce((a, b) => (b.close_rate <= a.close_rate ? b : a))
    const text = (await at(page, '#statsBar').textContent())!.replace(/\s+/g, ' ')
    expect(text).toContain(`BOTTOM ${low.close_rate.toFixed(1)}% day ${low.days_since_peak}`)
    expect(text).toMatch(new RegExp(`DURATION ${rows[0].days_since_peak}d`))
    expect(text).toContain(`CURRENT ${rows[0].close_rate.toFixed(1)}%`)
  } },

  'C-01': { title: '코인 메뉴를 열고 Esc로 닫는다', async run(page) {
    await start(page)
    await openCoins(page)
    await expect(at(page, '#coinMenu')).toBeVisible()
    await expect(at(page, '#searchInput')).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(at(page, '#coinMenu')).toBeHidden()
    await expect(at(page, '#toggleCoinMenu')).toBeFocused()
    await expect(at(page, '#toggleCoinMenu')).toHaveAttribute('aria-expanded', 'false')
  } },
  'C-02': { title: '기호와 이름으로 찾는다', async run(page) {
    await start(page)
    await openCoins(page)
    for (const text of ['eth', 'ETHEREUM']) {
      await search(page, text)
      expect(await symbols(page), text).toContain('ETH')
      expect(await symbols(page), text).not.toContain('BTC')
    }
  } },
  'C-03': { title: '바이낸스 번호로 찾는다', async run(page) {
    await start(page)
    await openCoins(page)
    for (const text of ['#B001', 'b001']) {
      await search(page, text)
      await expect(at(page, '.coin-item .coin-rank')).toHaveText(['#B001'])
    }
  } },
  'C-04': { title: '없는 이름은 안내한다', async run(page) {
    await start(page)
    await openCoins(page)
    await search(page, 'no-such-coin')
    await expect(at(page, '#coinList')).toHaveText('No coins found.')
  } },
  'C-05': { title: '목록 끝의 코인을 추가하면 위로 올라온다', async run(page) {
    await start(page)
    const added = await lastCoin(page)
    await openCoins(page)
    await coin(page, added.id).click()
    await expect(at(page, '.legend-title')).toHaveText('2 COINS')
    await expect(at(page, '#statsBar')).toBeEmpty()
    expect((await symbols(page)).slice(0, 2)).toEqual(['BTC', added.symbol.toUpperCase()])
    const now = await chart(page)
    expect(now.lines.sort()).toEqual(['bitcoin', added.id].map((id) => `${id}_${now.cycles[0]}_close`).sort())
  } },
  'C-06': { title: '하나 남은 코인은 뺄 수 없다', async run(page) {
    await start(page)
    await openCoins(page)
    await coin(page, 'bitcoin').click()
    await expect(coin(page, 'bitcoin')).toHaveClass(/active/)
    expect((await chart(page)).coins).toEqual(['bitcoin'])
  } },
  'C-07': { title: 'BTC를 빼면 추가한 코인만 남는다', async run(page) {
    await start(page)
    const { eth } = await names(page)
    await openCoins(page)
    await coin(page, eth).click()
    await expect(at(page, '.legend-title')).toHaveText('2 COINS')
    await coin(page, 'bitcoin').click()
    await expect(at(page, '.legend-title')).toHaveText('ETH/USDT')
    expect((await lines(page)).every((line) => line.startsWith(`${eth}_`))).toBe(true)
  } },
  'C-08': { title: '바이낸스 코인은 첫 종가를 100으로 보고 그린다', async run(page) {
    await start(page)
    await openCoins(page)
    await search(page, '#B001')
    const id = (await at(page, '.coin-item').first().getAttribute('data-id'))!
    const answer = page.waitForResponse('**/api/v3/klines**')
    await at(page, '.coin-item').first().click()
    const [, , , low, close] = (await (await answer).json())[0].map(Number)
    await expect.poll(async () => (await lines(page)).filter((line) => line.startsWith(id)).length, { timeout: 25_000 }).toBe(1)
    const now = await chart(page)
    expect(now.points[now.lines.find((line) => line.startsWith(id))!][0][1]).toBeCloseTo(low / close * 100, 3)
  } },
  'C-09': { title: '즐겨찾기는 새로 고쳐도 남는다', async run(page) {
    await start(page)
    const { eth } = await names(page)
    await openCoins(page)
    await coin(page, eth).locator('.coin-star').click()
    expect((await chart(page)).coins, 'starring must not select').toEqual(['bitcoin'])
    await at(page, '#favoriteCoinsView').click()
    await page.reload()
    await ready(page)
    await openCoins(page)
    await expect(at(page, '#favoriteCoinsView')).toHaveAttribute('aria-pressed', 'true')
    expect(await symbols(page)).toEqual(['BTC', 'ETH'])
    await expect(coin(page, eth).locator('.coin-star')).toHaveText('★')
  } },
  'C-10': { title: '즐겨찾기가 없으면 방법을 안내한다', async run(page) {
    await start(page)
    await openCoins(page)
    await at(page, '#favoriteCoinsView').click()
    await expect(at(page, '.coin-list-empty')).toContainText('Tap ☆')
    expect(await symbols(page)).toEqual(['BTC'])
  } },

  'Y-01': { title: '이전 사이클을 더하고 뺀다', async run(page) {
    await start(page)
    const [newest] = (await chart(page)).cycles
    const previous = cycleButtons(page).nth(-2)
    await previous.click()
    await expect(at(page, '#statsBar .stat-label').filter({ hasText: 'BOTTOM' })).toHaveCount(2)
    expect((await lines(page))).toEqual([newest - 1, newest].map((n) => `bitcoin_${n}_close`))
    await previous.click()
    await expect(at(page, '#statsBar .stat-label').filter({ hasText: 'BOTTOM' })).toHaveCount(1)
    expect(await lines(page)).toEqual([`bitcoin_${newest}_close`])
  } },
  'Y-02': { title: '모두 끄면 가장 최근 사이클이 켜진다', async run(page) {
    await start(page)
    const [newest] = (await chart(page)).cycles
    await cycleButtons(page).nth(-2).click()
    await expect.poll(() => lines(page)).toHaveLength(2)
    await cycleButtons(page).last().click()
    await expect.poll(() => lines(page)).toEqual([`bitcoin_${newest - 1}_close`])
    await cycleButtons(page).nth(-2).click()
    await expect.poll(() => lines(page)).toEqual([`bitcoin_${newest}_close`])
  } },
  'O-01': { title: '옵션 메뉴는 바깥을 누르면 닫힌다', async run(page) {
    await start(page)
    await at(page, '#showDropdownBtn').click()
    await expect(at(page, '#showDropdownMenu')).toBeVisible()
    await at(page, '.header-title').click()
    await expect(at(page, '#showDropdownMenu')).toBeHidden()
  } },
  'O-02': { title: 'BOX ZONE의 가격 표시를 켜고 끈다', async run(page) {
    await start(page)
    const labels = at(page, '#boxMarksOverlay > *')
    await option(page, '#chkBox', false)
    const boxLabels = labels.filter({ hasText: /^[HL]\d/ })
    await expect(boxLabels).toHaveCount(0)
    const before = await labels.count()
    const lines = (await chart(page)).series
    await option(page, '#chkBox', true)
    await expect.poll(() => labels.count()).toBeGreaterThan(before + 1)
    expect(await boxLabels.count()).toBeGreaterThan(1)
    expect((await chart(page)).series).toBeGreaterThan(lines)
    await option(page, '#chkBox', false)
    await expect.poll(() => labels.count()).toBe(before)
    await expect.poll(async () => (await chart(page)).series).toBe(lines)
  } },
  'O-03': { title: 'PREDICT를 끄면 EXTENDED도 꺼진다', async run(page) {
    await start(page)
    const guide = (text: string) => at(page, '#boxMarksOverlay .forecast-guide-label').getByText(text, { exact: true })
    await option(page, '#chkBearBull', false)
    await expect(at(page, '#chkExtendedForecast')).toBeDisabled()
    await option(page, '#chkBearBull', true)
    await expect(guide('NOW')).toBeVisible()
    await expect(guide('FORECAST')).toBeVisible()
    await option(page, '#chkExtendedForecast', true)
    await option(page, '#chkBearBull', false)
    await expect(guide('NOW')).toHaveCount(0)
    await expect(at(page, '#chkExtendedForecast')).not.toBeChecked()
    await expect(at(page, '#chkExtendedForecast')).toBeDisabled()
  } },
  'O-04': { title: '선을 더하는 옵션은 끄면 원래대로 돌아온다', async run(page) {
    await start(page)
    for (const id of ['#chkRange', '#chkSubBox', '#chkBB']) {
      await option(page, id, false)
      const before = (await chart(page)).series
      await option(page, id, true)
      await expect.poll(async () => (await chart(page)).series, id).toBeGreaterThan(before)
      await option(page, id, false)
      await expect.poll(async () => (await chart(page)).series, id).toBe(before)
    }
  } },
  'T-01': { title: '툴팁은 그날 선의 값을 보여준다', async run(page) {
    await start(page)
    const [cycle] = (await chart(page)).cycles
    const rows = await daily(page, 'bitcoin', cycle)
    const box = (await at(page, '#chart').boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 4 })
    const tip = at(page, '#crosshairTooltip')
    await expect(tip).toBeVisible()
    const day = Number((await tip.locator('.tt-day').textContent())!.replace('Day ', ''))
    // The line follows the lows down to the lowest day, then the highs.
    const lowest = rows.reduce((a, b) => (b.low_rate <= a.low_rate ? b : a)).days_since_peak
    const row = rows.find((r) => r.days_since_peak === day)!
    await expect(tip.locator('.tt-val').first()).toHaveText(`${(day <= lowest ? row.low_rate : row.high_rate).toFixed(2)}%`)
    await page.mouse.move(box.x + box.width / 2, 2)
    await expect(tip).toBeHidden()
  } },

  'C-11': { title: '불러오는 중에 뺀 코인은 나중에 나타나지 않는다', async run(page) {
    await start(page)
    const { eth } = await names(page)
    let arrived = false
    await page.route(isTable('alt_cycle_data', `coin_id=eq.${eth}`), async (route) => {
      const response = await route.fetch()
      await new Promise((resolve) => setTimeout(resolve, 1500))
      await route.fulfill({ response })
      arrived = true
    })
    await openCoins(page)
    await coin(page, eth).click()
    await expect(cycleButtons(page).last()).toContainText('LOADING')
    await coin(page, eth).click()
    await expect.poll(() => arrived).toBe(true)
    await page.waitForTimeout(500)
    expect((await lines(page)).every((line) => line.startsWith('bitcoin_'))).toBe(true)
    await expect(at(page, '.legend-title')).toHaveText('BTC/USDT')
  } },
  'Y-03': { title: '1,000일이 넘는 사이클도 끝까지 그린다', async run(page) {
    await start(page)
    const long = (await db(page, 'alt_cycle_data?coin_id=eq.bitcoin&days_since_peak=gt.1000&select=cycle_number,days_since_peak&order=days_since_peak.desc&limit=1'))[0]
    const all = (await db(page, 'alt_cycle_summary?coin_id=eq.bitcoin&select=cycle_number&order=cycle_number')).map((r) => r.cycle_number)
    await cycleButtons(page).nth(all.indexOf(long.cycle_number)).click()
    const key = `bitcoin_${long.cycle_number}_close`
    await expect.poll(() => lines(page)).toContain(key)
    const { points } = await chart(page)
    expect(points[key].at(-1)![0]).toBe(long.days_since_peak)
    expect(new Set(points[key].map(([day]) => day)).size).toBe(points[key].length)
  } },
  'P-01': { title: '하락 예측선은 DB의 마지막 예측값에서 끝난다', async run(page) {
    await start(page)
    const [cycle] = (await chart(page)).cycles
    const path = await db(page, `coin_prediction_paths?coin_id=eq.bitcoin&cycle_number=eq.${cycle}&scenario=eq.bear&select=day_x,value&order=day_x.desc`)
    test.skip(path.length === 0, 'DB에 비트코인 하락 예측이 없다')
    await option(page, '#chkBearBull', true)
    await option(page, '#chkExtendedForecast', true)
    const drawn = () => shellFrame(page).evaluate(async () => {
      const { chartState } = await import('/legacy/dist/chart-logic.js' as string)
      return Object.entries(chartState.seriesMap as Record<string, any>).map(([key, series]) => [key, series.data().filter((p: any) => p.value != null).map((p: any) => [Number(p.time), p.value])] as const)
    })
    await expect.poll(async () => (await drawn()).some(([, data]) => data.some(([day, value]: number[]) =>
      day === path[0].day_x && Math.abs(value - path[0].value) < 0.01))).toBe(true)
  } },
  'V-01': { title: '확대하고 옮겨도 라벨이 화면 안에 남는다', async run(page) {
    await start(page)
    await option(page, '#chkBox', true)
    await option(page, '#chkSubBox', true)
    const labels = at(page, '#boxMarksOverlay > *')
    await expect.poll(() => labels.count()).toBeGreaterThan(3)
    const before = await labels.count()
    const box = (await at(page, '#chart').boundingBox())!
    await page.mouse.move(box.x + box.width * 0.7, box.y + box.height / 2)
    for (let i = 0; i < 6; i++) await page.mouse.wheel(0, -240)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width * 0.6, box.y + box.height / 2, { steps: 5 })
    await page.mouse.up()
    // Zooming hides the labels of the days that left the view.
    await expect.poll(() => labels.count()).toBeLessThan(before)
    expect(await labels.count()).toBeGreaterThan(0)
    // Every box still named must reach into the days on screen, and nothing may spill out of the chart.
    const shown = (await labels.allTextContents()).map((text) => /^H(\d+) /.exec(text)?.[1]).filter(Boolean).map(Number)
    const reaching = await shellFrame(page).evaluate(async () => {
      const { chartState } = await import('/legacy/dist/chart-logic.js' as string)
      const { from, to } = chartState.chart.timeScale().getVisibleRange()
      const zones = Object.values(chartState.seriesMetaMap as Record<string, any>)[0].cycle.box_zones
      return zones.filter((z: any) => z.is_prediction === 0 && z.endX >= Number(from) && z.startX <= Number(to)).map((z: any) => Number(z.boxIndex) + 1)
    })
    expect(shown.filter((n) => !reaching.includes(n))).toEqual([])
    await expect(at(page, '#boxMarksOverlay')).toHaveCSS('overflow', 'hidden')
  } },

  'V-02': { title: '낮은 화면에서도 저점 설명이 잘리지 않는다', async run(page) {
    await page.setViewportSize({ width: 1200, height: 520 })
    await start(page)
    await at(page, '.cycle-low-mark').hover()
    const tip = at(page, '#crosshairTooltip')
    await expect(tip).toContainText('CYCLE LOW')
    const [box, area] = [(await tip.boundingBox())!, (await at(page, '#chart').boundingBox())!]
    expect(box.y).toBeGreaterThanOrEqual(area.y)
    expect(box.y + box.height).toBeLessThanOrEqual(area.y + area.height + 1)
  } },
  'V-03': { title: 'NOW와 FORECAST가 서로 가리지 않는다', async run(page) {
    await start(page)
    await option(page, '#chkBearBull', true)
    const guides = at(page, '#boxMarksOverlay .forecast-guide-label')
    await expect(guides).toHaveCount(2)
    const [a, b] = [(await guides.nth(0).boundingBox())!, (await guides.nth(1).boundingBox())!]
    expect(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y).toBe(true)
  } },

  'M-01': { title: '휴대폰 폭에 맞고 조작 버튼이 보인다', phone: true, async run(page) {
    await start(page)
    await fits(page, 390)
    await expect(at(page, '#chart canvas').first()).toBeVisible()
  } },
  'M-02': { title: '설정 창에서 코인을 추가한다', phone: true, async run(page) {
    await start(page)
    const { eth } = await names(page)
    await at(page, '#openMobileChartControls').tap()
    await expect(at(page, '#mobileChartControls')).toBeVisible()
    await coin(page, eth).tap()
    await at(page, '#mobileChartControls').getByRole('button', { name: 'Done' }).tap()
    await expect(at(page, '#mobileChartControls')).toBeHidden()
    await expect.poll(() => lines(page)).toHaveLength(2)
    await page.setViewportSize({ width: 1536, height: 864 })
    await expect(at(page, '#showDropdownBtn')).toBeVisible()
  } },
  'M-03': { title: 'Price는 선택한 코인의 최근 일봉이다', phone: true, async run(page) {
    await start(page)
    await at(page, '#priceViewTab').tap()
    await expect.poll(async () => (await candles(page)).length).toBeGreaterThan(30)
    const shown = await candles(page)
    expect(shown.length).toBeLessThanOrEqual(90)
    await expect(at(page, '#priceCoin')).toHaveValue('bitcoin')
    expect(shown.at(-1)!.close).toBe(await lastClose(page, 'bitcoin'))
    await expect(at(page, '#priceChartMessage')).toBeHidden()
    await expect(at(page, '#priceChart canvas').first()).toBeVisible()
  } },
  'M-04': { title: 'Price에서 코인을 바꾼다', phone: true, async run(page) {
    await start(page)
    const { eth } = await names(page)
    await at(page, '#priceViewTab').tap()
    await expect.poll(async () => (await candles(page)).length).toBeGreaterThan(30)
    await at(page, '#priceCoin').selectOption(eth)
    const close = await lastClose(page, eth)
    await expect.poll(async () => (await candles(page)).at(-1)?.close).toBe(close)
  } },
  'M-05': { title: '화면을 넓히면 Cycle로 돌아온다', phone: true, async run(page) {
    await start(page)
    await at(page, '#priceViewTab').tap()
    await expect(at(page, '#priceChartPanel')).toBeVisible()
    await page.setViewportSize({ width: 1536, height: 864 })
    await expect(at(page, '#cycleChartPanel')).toBeVisible()
    await expect(at(page, '#priceChartPanel')).toBeHidden()
  } },

  'M-06': { title: '가장 좁은 폭과 가로 화면에서도 넘치지 않는다', phone: true, async run(page) {
    await start(page)
    for (const [width, height] of [[360, 640], [844, 390]]) {
      await page.setViewportSize({ width, height })
      await fits(page, width)
      await expect.poll(async () => (await at(page, '#chart canvas').first().boundingBox())?.height ?? 0, `${width}x${height}`).toBeGreaterThan(120)
    }
  } },
  'M-07': { title: '화살표 키로 탭을 옮긴다', phone: true, async run(page) {
    await start(page)
    await at(page, '#cycleViewTab').focus()
    await page.keyboard.press('ArrowRight')
    await expect(at(page, '#priceViewTab')).toBeFocused()
    await expect(at(page, '#priceChartPanel')).toBeVisible()
    await page.keyboard.press('ArrowLeft')
    await expect(at(page, '#cycleViewTab')).toBeFocused()
    await expect(at(page, '#cycleChartPanel')).toBeVisible()
  } },

  'M-08': { title: '저점 글자가 화면 안에 다 보인다', phone: true, async run(page) {
    await start(page)
    const label = (await at(page, '.cycle-low-label').boundingBox())!
    expect(label.x).toBeGreaterThanOrEqual(0)
    expect(label.x + label.width).toBeLessThanOrEqual(390)
  } },

  'F-01': { title: 'DB 오류면 오류 화면이고 샘플로 바뀌지 않는다', async run(page) {
    await page.route(isData, broken)
    await open(page)
    await failedStart(page)
  } },
  'F-02': { title: 'DB가 응답하지 않으면 10초 뒤 알린다', async run(page) {
    await page.route(isData, () => {})
    const began = Date.now()
    await open(page)
    await expect(page.getByText('Dashboard data timed out')).toBeVisible({ timeout: 16_000 })
    expect(Date.now() - began).toBeGreaterThan(9_000)
    await failedStart(page)
  } },
  'F-03': { title: '복구 뒤 Retry를 누르면 차트가 나온다', async run(page) {
    await page.route(isData, broken)
    await open(page)
    await failedStart(page)
    await page.unroute(isData, broken)
    await page.getByRole('button', { name: 'Retry' }).click()
    await ready(page)
    await expect(at(page, '.legend-title')).toHaveText('BTC/USDT')
  } },
  'F-04': { title: '화면 틀을 못 받으면 오류 화면이다', async run(page) {
    await page.route('**/legacy/chart-shell-v2.html', (route) => route.fulfill({ status: 404, body: 'missing' }))
    await open(page)
    await failedStart(page)
  } },
  'F-05': { title: '바이낸스 목록이 없어도 DB 코인은 나온다', async run(page) {
    await page.route('**/legacy/binance-usdt.json', (route) => route.fulfill({ status: 404, body: '' }))
    await start(page)
    await openCoins(page)
    await expect(at(page, '.coin-item')).toHaveCount((await db(page, 'coins?select=id')).length)
    await expect(at(page, '.coin-rank').filter({ hasText: '#B' })).toHaveCount(0)
  } },
  'F-06': { title: '사이클 하나가 실패하면 ERROR를 붙이고 다시 시도한다', async run(page) {
    await start(page)
    const [newest] = (await chart(page)).cycles
    const failing = isTable('alt_cycle_data', `cycle_number=eq.${newest - 1}`)
    await page.route(failing, broken)
    const button = cycleButtons(page).nth(-2)
    await button.click()
    await expect(button).toContainText('ERROR', { timeout: 20_000 })
    expect(await lines(page)).toEqual([`bitcoin_${newest}_close`])
    await page.unroute(failing, broken)
    await button.click()
    await button.click()
    await expect.poll(() => lines(page)).toHaveLength(2)
    await expect(button).not.toContainText('ERROR')
  } },
  'F-07': { title: '바이낸스가 끊기면 그 코인만 실패한다', async run(page) {
    await page.route('**/api/v3/klines**', (route) => route.abort())
    await start(page)
    const before = await lines(page)
    await openCoins(page)
    await search(page, '#B001')
    await at(page, '.coin-item').first().click()
    await expect(cycleButtons(page).last()).toContainText('ERROR')
    expect(await lines(page)).toEqual(before)
  } },
  'F-08': { title: 'Price가 실패하면 Retry로 다시 받는다', phone: true, async run(page) {
    await start(page)
    const prices = isTable('ohlcv')
    await page.route(prices, broken)
    await at(page, '#priceViewTab').tap()
    await expect(at(page, '#priceChartStatus')).toHaveText('Unable to load prices.', { timeout: 20_000 })
    await page.unroute(prices, broken)
    await at(page, '#retryPriceChart').tap()
    await expect.poll(async () => (await candles(page)).length).toBeGreaterThan(30)
    await expect(at(page, '#priceChartMessage')).toBeHidden()
  } },
  'F-09': { title: 'Price 자료가 없으면 알린다', phone: true, async run(page) {
    await start(page)
    await page.route(isTable('ohlcv'), (route) => change(route, () => []))
    await at(page, '#priceViewTab').tap()
    await expect(at(page, '#priceChartStatus')).toHaveText('No daily prices available for this coin.')
    await expect(at(page, '#retryPriceChart')).toBeVisible()
  } },
  'F-10': { title: '깨진 즐겨찾기 저장값을 무시한다', async run(page) {
    await page.addInitScript(() => {
      if (!localStorage.getItem('altcycle.favoriteCoins')) localStorage.setItem('altcycle.favoriteCoins', '{broken')
    })
    await start(page)
    const { eth } = await names(page)
    await openCoins(page)
    await coin(page, eth).locator('.coin-star').click()
    await page.reload()
    await ready(page)
    await openCoins(page)
    await expect(coin(page, eth).locator('.coin-star')).toHaveText('★')
  } },
  'F-11': { title: '이름 속 HTML은 글자로 보인다', async run(page) {
    const tag = '<img src=x onerror="top.injected=1">'
    await page.route(isTable('coins'), (route) => change(route, (rows) => rows.map((r) => ({ ...r, name: `${r.name}${tag}` }))))
    await page.route(isTable('alt_cycle_data'), (route) => change(route, (rows) => rows.map((r) => ({ ...r, cycle_name: `${r.cycle_name}${tag}` }))))
    await start(page)
    await openCoins(page)
    await expect(coin(page, 'bitcoin').locator('.coin-name')).toContainText('<img')
    await expect(at(page, '#legend')).toContainText('<img')
    const box = (await at(page, '#chart').boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 4 })
    await expect(at(page, '#crosshairTooltip')).toContainText('<img')
    await expect(at(page, 'img')).toHaveCount(0)
    expect(await page.evaluate(() => (window as any).injected)).toBeUndefined()
  } },
  'F-12': { title: '늦게 온 이전 코인의 시세는 버린다', phone: true, async run(page) {
    await start(page)
    const { eth } = await names(page)
    let late = false
    await page.route(isTable('ohlcv', 'coin_id=eq.bitcoin'), async (route) => {
      const response = await route.fetch()
      await new Promise((resolve) => setTimeout(resolve, 2500))
      await route.fulfill({ response }).catch(() => {})
      late = true
    })
    await at(page, '#priceViewTab').tap()
    await at(page, '#priceCoin').selectOption(eth)
    const close = await lastClose(page, eth)
    await expect.poll(async () => (await candles(page)).at(-1)?.close).toBe(close)
    await expect.poll(() => late).toBe(true)
    await page.waitForTimeout(500)
    expect((await candles(page)).at(-1)?.close).toBe(close)
  } },
}
