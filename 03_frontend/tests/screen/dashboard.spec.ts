import { expect, test } from '@playwright/test'
import { scenarios } from './scenarios'

for (const phone of [false, true]) {
  test.describe(phone ? '모바일' : 'PC', () => {
    if (phone) test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
    for (const [id, scenario] of Object.entries(scenarios)) {
      if (Boolean(scenario.phone) !== phone) continue
      test(`${id} ${scenario.title}`, async ({ page }) => {
        const errors: string[] = []
        page.on('pageerror', (error) => errors.push(error.message))
        await scenario.run(page)
        expect(errors).toEqual([])
      })
    }
  })
}
