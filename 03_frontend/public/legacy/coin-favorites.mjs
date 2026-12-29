// Favorites live in this browser only. Symbols are stored because coin IDs differ between data sources.
const favoritesKey = 'altcycle.favoriteCoins';
const viewKey = 'altcycle.favoritesOnly';

function read(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(key)) ?? fallback;
  } catch {
    return fallback; // Storage can be blocked or edited by hand.
  }
}
function write(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // The choice still applies until the page closes.
  }
}

const saved = read(favoritesKey, []);
const favorites = new Set(Array.isArray(saved) ? saved.filter(symbol => typeof symbol === 'string') : []);
let onlyFavorites = read(viewKey, false) === true;
const keyOf = coin => String(coin.symbol ?? '').toUpperCase();

export const isFavorite = coin => favorites.has(keyOf(coin));
export function toggleFavorite(coin) {
  const key = keyOf(coin);
  if (!favorites.delete(key)) favorites.add(key);
  write(favoritesKey, [...favorites]);
}
export const showsFavoritesOnly = () => onlyFavorites;
export function setFavoritesOnly(value) {
  onlyFavorites = value;
  write(viewKey, value);
}
