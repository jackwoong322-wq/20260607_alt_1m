import base from './playwright.config'

// Checks the screen tests themselves: each test puts one fault into the page and expects a scenario to fail.
export default { ...base, testMatch: 'faults.spec.ts', workers: 6, expect: { timeout: 5_000 } }
