// Favorites live in this browser only. Symbols are stored because coin IDs differ between data sources.
import type { Coin } from './types.js';

const favoritesKey = 'altcycle.favoriteCoins';
const viewKey = 'altcycle.favoritesOnly';

function read(key: string, fallback: unknown): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null') ?? fallback;
  } catch {
    return fallback; // Storage can be blocked or edited by hand.
  }
}
function write(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // The choice still applies until the page closes.
  }
}

const saved = read(favoritesKey, []);
const favorites = new Set<string>(Array.isArray(saved) ? saved.filter(symbol => typeof symbol === 'string') : []);
let onlyFavorites = read(viewKey, false) === true;
const keyOf = (coin: Coin) => String(coin.symbol ?? '').toUpperCase();

export const isFavorite = (coin: Coin) => favorites.has(keyOf(coin));
export function toggleFavorite(coin: Coin): void {
  const key = keyOf(coin);
  if (!favorites.delete(key)) favorites.add(key);
  write(favoritesKey, [...favorites]);
}
export const showsFavoritesOnly = () => onlyFavorites;
export function setFavoritesOnly(value: boolean): void {
  onlyFavorites = value;
  write(viewKey, value);
}
