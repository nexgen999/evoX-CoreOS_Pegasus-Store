// Enrichissement des fiches NoPayStation via SteamGridDB (jaquettes manquantes).
// La clé API vient uniquement de la variable d'environnement STEAMGRIDDB_API_KEY (secret GitHub).
//   STEAMGRIDDB_MAX_PER_RUN (optionnel, défaut 400), STEAMGRIDDB_DELAY_MS (défaut 1500),
//   STEAMGRIDDB_MAX_QUERIES (défaut 2).
// Rien n'est jamais écrit dans le dépôt ni affiché dans les logs.

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { buildQueries, bestTitleScore } from './titles.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const API_BASE = 'https://www.steamgriddb.com/api/v2';
const CACHE_PATH = path.resolve(__dirname, '../../.steamgriddb_cache.json');
const CACHE_VERSION = 1;
const SCORE_THRESHOLD = 0.7;
const DEFAULT_ICON_PREFIX = 'https://images.unsplash.com/';
const PLATFORMS = new Set(['PS3', 'PSV', 'PSP', 'PSX', 'PSM']);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function getConfig() {
  const apiKey = (process.env.STEAMGRIDDB_API_KEY || '').trim();
  const maxRaw = Number(process.env.STEAMGRIDDB_MAX_PER_RUN);
  const maxPerRun = Number.isFinite(maxRaw) && maxRaw > 0 ? Math.floor(maxRaw) : 400;
  const delayRaw = Number(process.env.STEAMGRIDDB_DELAY_MS);
  const delayMs = Number.isFinite(delayRaw) && delayRaw >= 0 ? Math.floor(delayRaw) : 1500;
  const queriesRaw = Number(process.env.STEAMGRIDDB_MAX_QUERIES);
  const maxQueries = Number.isFinite(queriesRaw) && queriesRaw > 0 ? Math.floor(queriesRaw) : 2;
  if (!apiKey) return null;
  return { apiKey, maxPerRun, delayMs, maxQueries };
}

async function apiGet(endpoint, apiKey) {
  const url = `${API_BASE}/${endpoint}`;
  for (let attempt = 1; attempt <= 2; attempt++) {
    let res;
    try {
      res = await fetch(url, {
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: 'application/json',
          'User-Agent': 'evoX-Pegasus-Store/1.0',
        },
        signal: AbortSignal.timeout(20000),
      });
    } catch (err) {
      if (attempt === 2) return { networkError: true, message: err.message };
      await sleep(2000);
      continue;
    }
    if (res.status === 429 || [500, 502, 503, 504].includes(res.status)) {
      if (attempt === 2) return { rateLimited: true, status: res.status };
      await sleep(6000);
      continue;
    }
    let text = '';
    let data = null;
    try {
      text = await res.text();
      data = JSON.parse(text);
    } catch {}
    return { status: res.status, ok: res.ok, data, bodyPreview: text.slice(0, 200) };
  }
  return { networkError: true, message: 'échec réseau' };
}

function isAuthError(result) {
  if (!result) return false;
  if (result.status === 401 || result.status === 403) return true;
  const body = (result.bodyPreview || '').toLowerCase();
  return body.includes('invalid key') || body.includes('invalid api key') || body.includes('unauthorized');
}

function loadCache() {
  try {
    if (fs.existsSync(CACHE_PATH)) {
      const data = JSON.parse(fs.readFileSync(CACHE_PATH, 'utf-8'));
      if (data && typeof data === 'object' && !Array.isArray(data)) return data;
    }
  } catch {}
  return {};
}

function saveCache(cache) {
  try {
    fs.writeFileSync(CACHE_PATH, JSON.stringify(cache, null, 2), 'utf-8');
  } catch {}
}

// Choisit la meilleure grille : format portrait 600x900 de préférence (jaquette de boîtier).
function pickBestGrid(grids) {
  const list = (Array.isArray(grids) ? grids : [])
    .filter((g) => g && typeof g === 'object' && /^https?:\/\//i.test(String(g.url || '')));
  if (list.length === 0) return null;
  const scoreGrid = (g) => {
    const w = Number(g.width) || 0;
    const h = Number(g.height) || 0;
    let s = 0;
    if (w === 600 && h === 900) s += 10;
    else if (h > w && h / w >= 1.3 && h / w <= 1.6) s += 6;
    else if (w > h) s -= 2;
    if (/^image\/(png|jpeg)$/i.test(String(g.mime || ''))) s += 1;
    return s;
  };
  let best = list[0];
  let bestScore = scoreGrid(best);
  for (const g of list.slice(1)) {
    const s = scoreGrid(g);
    if (s > bestScore) { best = g; bestScore = s; }
  }
  return best;
}

function pickBestCandidate(queries, candidates) {
  let best = null;
  for (const item of candidates || []) {
    if (!item || typeof item !== 'object') continue;
    const name = String(item.name || '').trim();
    if (!name || !item.id) continue;
    const match = bestTitleScore(queries, [name]);
    if (match.score < SCORE_THRESHOLD) continue;
    if (!best || match.score > best.score) best = { candidate: item, name, score: match.score, query: match.query };
  }
  return best;
}

function baseKey(game) {
  return `${game.category}:${String(game.titleId || '').toUpperCase()}`;
}

// Applique le cache .steamgriddb_cache.json : seulement là où aucune jaquette n'existe déjà.
function applySteamGridCache(games, cache) {
  let covers = 0;
  for (const game of games) {
    if (!game.titleId || game.titleId === 'N/A') continue;
    if (!PLATFORMS.has(game.category)) continue;
    const entry = cache[baseKey(game)];
    if (!entry || entry.missing || !entry.icon) continue;
    const iconIsDefault = !game.icon || String(game.icon).startsWith(DEFAULT_ICON_PREFIX);
    if (!iconIsDefault) continue;
    game.icon = entry.icon;
    game.iconSource = 'steamgriddb';
    covers++;
  }
  return covers;
}

export async function enrichNpsWithSteamGridDB(games, options = {}) {
  const cache = loadCache();
  const offline = options.offline === true || process.env.SCRAPE_OFFLINE === '1';

  if (offline) {
    const covers = applySteamGridCache(games, cache);
    const cachedOk = Object.values(cache).filter((v) => v && v.icon).length;
    console.log(`  ✓ SteamGridDB (cache hors ligne) : ${covers} jaquettes appliquées (${cachedOk} jaquettes en cache).`);
    return;
  }

  const cfg = getConfig();
  if (!cfg) {
    console.log('ℹ SteamGridDB : clé absente (STEAMGRIDDB_API_KEY), scraping ignoré.');
    return;
  }

  // Cibles : un seul TID par plateforme pour les fiches "Jeux" encore sans jaquette.
  const seenKeys = new Set();
  const targets = [];
  for (const game of games) {
    if (game.npsType !== 'Jeu') continue;
    if (!PLATFORMS.has(game.category)) continue;
    if (!game.titleId || game.titleId === 'N/A') continue;
    const key = baseKey(game);
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    const iconIsDefault = !game.icon || String(game.icon).startsWith(DEFAULT_ICON_PREFIX);
    if (!iconIsDefault) continue;
    targets.push({ key, game });
  }

  if (targets.length === 0) {
    console.log('\n  SteamGridDB : aucun jeu NoPayStation sans jaquette.');
    return;
  }

  const pending = targets.filter((t) => {
    const entry = cache[t.key];
    if (!entry) return true;
    if (entry.missing && entry.v !== CACHE_VERSION) return true;
    return false;
  });

  console.log(`\n  SteamGridDB : ${targets.length} jeux sans jaquette (${targets.length - pending.length} déjà en cache, ${pending.length} à rechercher, max ${cfg.maxPerRun} ce run).`);

  let processed = 0;
  let lookedUp = 0;
  let requests = 0;
  let stopped = false;
  let authFailed = false;
  const maxRequests = cfg.maxPerRun * (cfg.maxQueries + 1);

  try {
    for (const target of pending) {
      if (lookedUp >= cfg.maxPerRun || requests >= maxRequests || stopped || authFailed) break;
      const { key, game } = target;
      const allQueries = buildQueries(game.title);
      const queries = (allQueries.length > 0 ? allQueries : [String(game.title || '')]).slice(0, cfg.maxQueries);

      let found = null;
      let hadError = false;

      // 1. Recherche du jeu
      for (const q of queries) {
        if (stopped || authFailed) break;
        requests++;
        const res = await apiGet(`search/autocomplete/${encodeURIComponent(q)}`, cfg.apiKey);
        await sleep(cfg.delayMs);
        if (isAuthError(res)) {
          console.warn('  ! SteamGridDB : clé refusée (vérifier le secret STEAMGRIDDB_API_KEY).');
          authFailed = true;
          break;
        }
        if (res.networkError) {
          console.warn(`  ! SteamGridDB ${key} : erreur réseau (${res.message || 'inconnue'}), nouvel essai au prochain run.`);
          hadError = true;
          break;
        }
        if (res.rateLimited) {
          console.warn(`  ! SteamGridDB : limite ou serveur occupé (HTTP ${res.status}). Arrêt du scraping pour ce run, la suite au prochain run.`);
          stopped = true;
          break;
        }
        if (!res.ok || !res.data || res.data.success === false) {
          hadError = true;
          break;
        }
        const match = pickBestCandidate(allQueries, res.data.data);
        if (match) { found = match; break; }
      }

      if (authFailed || stopped) break;
      if (!found && hadError) continue;

      // 2. Récupération des jaquettes du jeu trouvé
      let grid = null;
      if (found) {
        requests++;
        const res = await apiGet(
          `games/${encodeURIComponent(String(found.candidate.id))}/grids?types=static&mimes=image/png,image/jpeg&nsfw=false&humor=false&epilepsy=false`,
          cfg.apiKey
        );
        await sleep(cfg.delayMs);
        if (isAuthError(res)) {
          console.warn('  ! SteamGridDB : clé refusée (vérifier le secret STEAMGRIDDB_API_KEY).');
          authFailed = true;
          break;
        }
        if (res.networkError) {
          console.warn(`  ! SteamGridDB ${key} : erreur réseau (${res.message || 'inconnue'}), nouvel essai au prochain run.`);
          hadError = true;
        } else if (res.rateLimited) {
          console.warn(`  ! SteamGridDB : limite ou serveur occupé (HTTP ${res.status}). Arrêt du scraping pour ce run, la suite au prochain run.`);
          stopped = true;
          break;
        } else if (!res.ok || !res.data || res.data.success === false) {
          hadError = true;
        } else {
          grid = pickBestGrid(res.data.data);
        }
      }

      if (authFailed || stopped) break;
      if (!found && hadError) continue;

      lookedUp++;
      if (found && grid) {
        cache[key] = {
          v: CACHE_VERSION,
          icon: grid.url,
          matchedTitle: found.name,
          matchedQuery: found.query,
          score: Number(found.score.toFixed(2)),
          checkedAt: new Date().toISOString(),
        };
      } else if (found && hadError) {
        continue; // erreur réseau sur les grilles : non mis en cache
      } else {
        cache[key] = {
          v: CACHE_VERSION,
          missing: true,
          ...(found ? { matchedTitle: found.name, matchedQuery: found.query, score: Number(found.score.toFixed(2)) } : {}),
          checkedAt: new Date().toISOString(),
        };
      }

      processed++;
      const entry = cache[key];
      console.log(`  [SGDB +${processed}] (${lookedUp}/${Math.min(pending.length, cfg.maxPerRun)}) ${game.category} ${game.titleId} "${String(game.title).slice(0, 40)}" → ${entry.missing ? 'introuvable' : `OK "${entry.matchedTitle}" (${entry.score})`}`);

      if (processed % 25 === 0) saveCache(cache);
    }
  } catch (err) {
    console.warn(`  ! SteamGridDB : erreur inattendue (${err && err.message ? err.message : err}). Arrêt du scraping pour ce run, cache sauvegardé.`);
  }

  saveCache(cache);
  const covers = applySteamGridCache(games, cache);
  const cachedOk = Object.values(cache).filter((v) => v && v.icon).length;
  console.log(`  ✓ SteamGridDB : ${covers} jaquettes appliquées (${cachedOk} jaquettes en cache).`);
  if (lookedUp < pending.length && !stopped && !authFailed) {
    console.log(`  ℹ SteamGridDB : plafond de ${cfg.maxPerRun} jeux atteint pour ce run, la suite au prochain run.`);
  }
}

export const _internals = {
  pickBestGrid,
  pickBestCandidate,
  applySteamGridCache,
  loadCache,
};
