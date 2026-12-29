import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { setupCoinMenuToggle } from '../public/legacy/coin-menu-toggle.mjs';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const shell = read('../public/legacy/chart-shell-v2.html');
const css = read('../public/legacy/chart-v2.css');

function setup() {
  const classes = new Set();
  const container = { classList: {
    toggle: (name, on) => (on ? classes.add(name) : classes.delete(name)),
    contains: name => classes.has(name),
  } };
  const focused = [];
  const attributes = { 'aria-expanded': 'false' };
  const button = Object.assign(new EventTarget(), {
    getAttribute: name => attributes[name],
    setAttribute: (name, value) => { attributes[name] = value; },
    focus: () => focused.push('button'),
  });
  const menu = Object.assign(new EventTarget(), { parentElement: container });
  const elements = { toggleCoinMenu: button, coinMenu: menu, searchInput: { focus: () => focused.push('search') } };
  const page = Object.assign(new EventTarget(), { getElementById: id => elements[id] });
  setupCoinMenuToggle(page);
  return {
    menu, focused,
    click: () => button.dispatchEvent(new Event('click')),
    press: key => page.dispatchEvent(Object.assign(new Event('keydown'), { key })),
    state: () => [classes.has('coins-open'), attributes['aria-expanded']],
  };
}

test('the coin menu starts folded and its button announces that', () => {
  assert.deepEqual(setup().state(), [false, 'false']);
  assert.match(shell, /<div class="container">/);
  assert.match(shell, /<button[^>]+id="toggleCoinMenu"[^>]+aria-controls="coinMenu"[^>]+aria-expanded="false"/);
  assert.match(css, /\.container:not\(\.coins-open\) > \.sidebar\s*\{\s*display:\s*none/);
});
test('the button opens the menu at the search box and folds it again', () => {
  const ui = setup();
  ui.click();
  assert.deepEqual(ui.state(), [true, 'true']);
  assert.deepEqual(ui.focused, ['search']);
  ui.click();
  assert.deepEqual(ui.state(), [false, 'false']);
});
test('Escape folds the menu wherever the focus is and returns it to the button', () => {
  const ui = setup();
  ui.click();
  ui.press('a');
  assert.deepEqual(ui.state(), [true, 'true']);
  ui.press('Escape');
  assert.deepEqual(ui.state(), [false, 'false']);
  assert.equal(ui.focused.at(-1), 'button');
});
test('Escape inside the phone settings dialog is left to the dialog', () => {
  const ui = setup();
  ui.click();
  ui.menu.parentElement = {};
  ui.press('Escape');
  assert.deepEqual(ui.state(), [true, 'true']);
});
test('the phone settings dialog shows the coin list without the fold button', () => {
  assert.match(css, /\.mobile-controls \.coin-menu-toggle\s*\{\s*display:\s*none/);
});
test('the production shell connects the fold button', () => {
  assert.match(shell, /coin-menu-toggle\.mjs[\s\S]*?setupCoinMenuToggle\(document\);/);
});
