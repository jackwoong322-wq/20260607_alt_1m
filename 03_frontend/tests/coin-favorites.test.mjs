import assert from 'node:assert/strict';
import test from 'node:test';

let copy = 0;
// Every import acts as a freshly opened page.
const open = storage => {
  globalThis.localStorage = storage;
  return import(`../public/legacy/coin-favorites.mjs?page=${copy++}`);
};
const memory = (entries = {}) => {
  const map = new Map(Object.entries(entries));
  return { getItem: key => map.get(key) ?? null, setItem: (key, value) => map.set(key, value) };
};

test('favorites and the chosen list survive a reload', async () => {
  const storage = memory();
  const first = await open(storage);
  assert.equal(first.showsFavoritesOnly(), false);
  first.toggleFavorite({ symbol: 'AAVE' });
  first.toggleFavorite({ symbol: 'ETH' });
  first.toggleFavorite({ symbol: 'ETH' });
  first.setFavoritesOnly(true);
  const second = await open(storage);
  assert.equal(second.isFavorite({ symbol: 'AAVE' }), true);
  assert.equal(second.isFavorite({ symbol: 'ETH' }), false);
  assert.equal(second.showsFavoritesOnly(), true);
});
test('a favorite is recognized when the data source changes its ID or letter case', async () => {
  const page = await open(memory());
  page.toggleFavorite({ coin_id: 'binance:AAVE', symbol: 'AAVE' });
  assert.equal(page.isFavorite({ coin_id: 'aave', symbol: 'aave' }), true);
});
test('damaged saved values are ignored', async () => {
  for (const value of ['{broken', '"AAVE"', '{"a":1}', '[1,null]']) {
    const page = await open(memory({ 'altcycle.favoriteCoins': value, 'altcycle.favoritesOnly': value }));
    assert.equal(page.isFavorite({ symbol: 'AAVE' }), false);
    assert.equal(page.showsFavoritesOnly(), false);
  }
});
test('blocked storage still allows favorites until the page closes', async () => {
  const deny = () => { throw new Error('denied'); };
  const page = await open({ getItem: deny, setItem: deny });
  page.toggleFavorite({ symbol: 'AAVE' });
  assert.equal(page.isFavorite({ symbol: 'AAVE' }), true);
});
