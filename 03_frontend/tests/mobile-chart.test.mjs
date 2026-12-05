import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { setupMobileChartControls } from '../public/legacy/mobile-chart-controls.mjs';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const index = read('../index.html');
const shell = read('../public/legacy/chart-shell-v2.html');
const css = read('../public/legacy/chart-v2.css');
const phoneMedia = '@media (max-width: 600px), (max-width: 960px) and (max-height: 480px) and (pointer: coarse)';
const phoneStyles = css.split(phoneMedia)[1] ?? '';

test('the frame and legacy chart use the same phone breakpoint', () => {
  assert.ok(index.includes(phoneMedia));
  assert.ok(phoneStyles);
  assert.match(index.split(phoneMedia)[1], /iframe\s*\{\s*height:\s*100dvh/);
});

test('only phone styles collapse the original panels and remove chart height floors', () => {
  assert.match(css.split(phoneMedia)[0], /#chart\s*\{[^}]*min-height:\s*420px/);
  for (const selector of ['.container > .sidebar', '.main > .chart-toolbar', '.main > .stats-bar']) {
    assert.ok(phoneStyles.includes(selector));
  }
  assert.match(phoneStyles, /\.chart-area,\s*#chart\s*\{\s*min-height:\s*0/);
});

test('the chart settings dialog has a labeled trigger and a native close action', () => {
  assert.match(shell, /<button[^>]+aria-controls="mobileChartControls"[^>]+aria-haspopup="dialog"/);
  assert.match(shell, /<dialog[^>]+id="mobileChartControls"[^>]+aria-labelledby="mobileChartControlsTitle"/);
  assert.match(shell, /<form method="dialog">\s*<button[^>]+autofocus/);
});

test('each shared chart control has one DOM instance', () => {
  for (const id of ['coinList', 'searchInput', 'cycleToggles', 'showDropdownBtn', 'legend', 'statsBar']) {
    assert.equal([...shell.matchAll(new RegExp(`id="${id}"`, 'g'))].length, 1, id);
  }
});

test('the settings button is hidden by default and has a 44px phone touch target', () => {
  assert.match(css.split(phoneMedia)[0], /\.mobile-controls-button\s*\{\s*display:\s*none/);
  assert.match(phoneStyles, /\.mobile-controls-button\s*\{[^}]*min-height:\s*44px/);
});

test('the detailed legend leaves the graph clear while retaining the coin label', () => {
  assert.match(phoneStyles, /\.chart-area \.legend > :not\(\.legend-title\)\s*\{\s*display:\s*none/);
});

test('the production shell connects the mobile settings script', () => {
  assert.match(shell, /const \{ setupMobileChartControls \} = await import\([\s\S]*?\/legacy\/mobile-chart-controls\.mjs'[\s\S]*?setupMobileChartControls\(document\);/);
});

function setup() {
  const trigger = new EventTarget();
  const dialog = new EventTarget();
  const window = new EventTarget();
  const panels = ['coins', 'cycles', 'legend', 'stats'].map((panel) => ({
    panel,
    parentElement: { insertBefore: (element, next) => restored.push([element.panel, next]) },
    nextSibling: panel === 'stats' ? null : `after-${panel}`,
  }));
  const displayed = [];
  const restored = [];
  const content = { append: (element) => displayed.push(element.panel) };
  dialog.querySelector = () => content;
  dialog.open = false;
  dialog.showModal = () => { dialog.open = true; };
  dialog.close = () => {
    dialog.open = false;
    dialog.dispatchEvent(new Event('close'));
  };
  let buttonDisplay = 'inline-block';
  window.getComputedStyle = () => ({ display: buttonDisplay });
  const document = {
    defaultView: window,
    getElementById: (id) => ({ openMobileChartControls: trigger, mobileChartControls: dialog })[id],
    querySelectorAll: () => panels,
  };
  setupMobileChartControls(document);
  return {
    dialog,
    open: () => trigger.dispatchEvent(new Event('click')),
    resize: (display) => {
      buttonDisplay = display;
      window.dispatchEvent(new Event('resize'));
    },
    displayed,
    restored,
  };
}

for (const panel of ['coins', 'cycles', 'legend', 'stats']) {
  test(`moves the original ${panel} panel into settings`, () => {
    const state = setup();
    state.open();
    assert.equal(state.dialog.open, true);
    assert.ok(state.displayed.includes(panel));
  });
  test(`restores the original position of the ${panel} panel`, () => {
    const state = setup();
    state.open();
    state.dialog.close();
    assert.deepEqual(state.restored.find(([name]) => name === panel), [
      panel,
      panel === 'stats' ? null : `after-${panel}`,
    ]);
  });
}

test('a second click while settings are open does not move the panels twice', () => {
  const state = setup();
  state.open();
  state.open();
  assert.equal(state.displayed.length, 4);
});

test('a queued close event does not restore the panels after a reopen', () => {
  const state = setup();
  state.open();
  state.dialog.dispatchEvent(new Event('close'));
  assert.deepEqual(state.restored, []);
});

test('resizing within the phone layout keeps settings open', () => {
  const state = setup();
  state.open();
  state.resize('inline-block');
  assert.equal(state.dialog.open, true);
});

test('resizing to the desktop layout closes settings and restores all panels', () => {
  const state = setup();
  state.open();
  state.resize('none');
  assert.equal(state.dialog.open, false);
  assert.equal(state.restored.length, 4);
});

test('resizing a closed dialog does not move its panels', () => {
  const state = setup();
  state.resize('none');
  assert.deepEqual(state.restored, []);
  assert.deepEqual(state.displayed, []);
});
