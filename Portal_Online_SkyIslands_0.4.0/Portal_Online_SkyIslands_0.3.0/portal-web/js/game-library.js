const STORAGE_KEY = 'portal.player.library.v1';
const GAME_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,119}$/i;

function cleanIds(value, maxItems) {
  if (!Array.isArray(value)) return [];
  const result = [];
  const seen = new Set();
  for (const raw of value) {
    if (typeof raw !== 'string' || !GAME_ID_PATTERN.test(raw) || seen.has(raw)) continue;
    seen.add(raw);
    result.push(raw);
    if (result.length >= maxItems) break;
  }
  return result;
}

export function normalizeGameLibrary(value) {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  return {
    favorites: cleanIds(source.favorites, 200),
    recentlyPlayed: cleanIds(source.recentlyPlayed, 12)
  };
}

export function loadGameLibrary(storage) {
  try {
    const target = storage ?? globalThis.localStorage;
    const raw = target?.getItem(STORAGE_KEY);
    return normalizeGameLibrary(raw ? JSON.parse(raw) : null);
  } catch {
    return normalizeGameLibrary(null);
  }
}

export function saveGameLibrary(library, storage) {
  try {
    const target = storage ?? globalThis.localStorage;
    if (!target?.setItem) return false;
    target.setItem(STORAGE_KEY, JSON.stringify(normalizeGameLibrary(library)));
    return true;
  } catch {
    return false;
  }
}

export function toggleFavoriteGame(library, gameId) {
  const next = normalizeGameLibrary(library);
  if (typeof gameId !== 'string' || !GAME_ID_PATTERN.test(gameId)) return next;
  next.favorites = next.favorites.includes(gameId)
    ? next.favorites.filter((id) => id !== gameId)
    : [gameId, ...next.favorites].slice(0, 200);
  return next;
}

export function addRecentlyPlayedGame(library, gameId) {
  const next = normalizeGameLibrary(library);
  if (typeof gameId !== 'string' || !GAME_ID_PATTERN.test(gameId)) return next;
  next.recentlyPlayed = [gameId, ...next.recentlyPlayed.filter((id) => id !== gameId)].slice(0, 12);
  return next;
}

export function getFavoriteGames(catalog, library) {
  if (!Array.isArray(catalog)) return [];
  const saved = new Set(normalizeGameLibrary(library).favorites);
  return catalog.filter((game) => game && saved.has(game.id));
}

export function getRecentlyPlayedGames(catalog, library) {
  if (!Array.isArray(catalog)) return [];
  const byId = new Map(catalog.filter(Boolean).map((game) => [game.id, game]));
  return normalizeGameLibrary(library).recentlyPlayed
    .map((id) => byId.get(id))
    .filter(Boolean);
}
