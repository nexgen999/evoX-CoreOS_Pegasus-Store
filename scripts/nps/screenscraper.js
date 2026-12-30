// Enrichissement des fiches NoPayStation via l'API ScreenScraper.
// Les identifiants viennent uniquement de variables d'environnement (secrets GitHub) :
//   SCREENSCRAPER_DEV_ID, SCREENSCRAPER_DEV_PASSWORD, SCREENSCRAPER_DEV_DEBUG_PASSWORD (optionnel),
//   SCREENSCRAPER_SS_ID (optionnel), SCREENSCRAPER_SS_PASSWORD (optionnel),
//   SCREENSCRAPER_SOFTNAME (optionnel), SCREENSCRAPER_MAX_PER_RUN (optionnel), SCREENSCRAPER_DELAY_MS (optionnel),
//   SCREENSCRAPER_MAX_QUERIES (optionnel, nombre de requêtes de secours par jeu).
// Rien n'est jamais écrit dans le dépôt ni affiché dans les logs.

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  cleanTitle,
  normalizeComparable,
  titleScore,
  bestTitleScore,
  buildQueries,
} from './titles.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const API_BASE = 'https://api.screenscraper.fr/api2';
const CACHE_PATH = path.resolve(__dirname, '../../.screenscraper_cache.json');
// Version du cache : passer à 3 invalide les "introuvables" pour les retenter.
const CACHE_VERSION = 2;

// Identifiants de systèmes ScreenScraper
const SYSTEM_IDS = {
  PS3: 59,
  PSV: 62,
  PSP: 61,
  PSX: 57,
};

const REGION_PRIORITY = ['fr', 'eu', 'us', 'ss', 'wor', 'jp'];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function getConfig() {
  const devId = (process.env.SCREENSCRAPER_DEV_ID || '').trim();
  const devPasswords = Array.from(new Set(
    [process.env.SCREENSCRAPER_DEV_PASSWORD, process.env.SCREENSCRAPER_DEV_DEBUG_PASSWORD]
      .map((v) => (v || '').trim())
      .filter(Boolean)
  ));
  const ssId = (process.env.SCREENSCRAPER_SS_ID || '').trim();
  const ssPasswords = Array.from(new Set(
    [process.env.SCREENSCRAPER_SS_PASSWORD, process.env.SCREENSCRAPER_DEV_PASSWORD, process.env.SCREENSCRAPER_DEV_DEBUG_PASSWORD]
      .map((v) => (v || '').trim())
      .filter(Boolean)
  ));
  const softname = (process.env.SCREENSCRAPER_SOFTNAME || 'evoX-Pegasus-Store').trim();
  const maxPerRunRaw = Number(process.env.SCREENSCRAPER_MAX_PER_RUN);
  const maxPerRun = Number.isFinite(maxPerRunRaw) && maxPerRunRaw > 0 ? Math.floor(maxPerRunRaw) : 1500;
  const delayRaw = Number(process.env.SCREENSCRAPER_DELAY_MS);
  const delayMs = Number.isFinite(delayRaw) && delayRaw >= 0 ? Math.floor(delayRaw) : 2000;
  const maxQueriesRaw = Number(process.env.SCREENSCRAPER_MAX_QUERIES);
  const maxQueries = Number.isFinite(maxQueriesRaw) && maxQueriesRaw > 0 ? Math.floor(maxQueriesRaw) : 3;

  if (!devId || devPasswords.length === 0) return null;

  // Combinaisons possibles d'identifiants (dev puis membre). La première qui répond OK est gardée.
  const authPairs = [];
  for (const devPassword of devPasswords) {
    if (ssId && ssPasswords.length > 0) {
      for (const ssPassword of ssPasswords) {
        authPairs.push({ devid: devId, devpassword: devPassword, softname, ssid: ssId, sspassword: ssPassword });
      }
    }
    authPairs.push({ devid: devId, devpassword: devPassword, softname });
  }
  return { authPairs, maxPerRun, delayMs, maxQueries };
}

function buildUrl(endpoint, auth, query) {
  const url = new URL(`${API_BASE}/${endpoint}`);
  const params = { ...auth, ...query, output: 'json' };
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') {
      url.searchParams.set(key, String(value));
    }
  }
  return url.toString();
}

async function apiFetch(endpoint, auth, query) {
  const url = buildUrl(endpoint, auth, query);
  for (let attempt = 1; attempt <= 2; attempt++) {
    let res;
    try {
      res = await fetch(url, {
        headers: { 'User-Agent': 'evoX-Pegasus-Store/1.0' },
        signal: AbortSignal.timeout(25000),
      });
    } catch (err) {
      if (attempt === 2) return { networkError: true, message: err.message };
      await sleep(2500);
      continue;
    }

    // Surcharge serveur / limite de débit : on attend puis on réessaie une fois
    if ([429, 500, 502, 503, 504].includes(res.status)) {
      if (attempt === 2) return { rateLimited: true, status: res.status };
      await sleep(6000);
      continue;
    }

    let text = '';
    try {
      text = await res.text();
    } catch (err) {
      if (attempt === 2) return { networkError: true, message: err.message };
      await sleep(2500);
      continue;
    }
    let data = null;
    try { data = JSON.parse(text); } catch { data = null; }
    return { status: res.status, ok: res.ok, data, bodyPreview: text.slice(0, 200) };
  }
  return { networkError: true, message: 'échec réseau' };
}

function isLoginError(result) {
  if (!result) return false;
  if (result.status === 401 || result.status === 403) return true;
  const body = (result.bodyPreview || '').toLowerCase();
  return body.includes('erreur de login');
}

// ---------------------------------------------------------------------------
// Extraction tolérante des champs JSON ScreenScraper (la forme varie selon les jeux)
// ---------------------------------------------------------------------------

function asArray(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value;
  if (typeof value === 'object') return Object.values(value);
  return [value];
}

function pickLocalized(list, keyPriority, textKey = 'text') {
  const entries = asArray(list).filter((x) => x && typeof x === 'object');
  if (entries.length === 0) return '';
  const pick = (entry) => String(entry[textKey] || entry.text || entry.name || entry.valeur || '').trim();
  for (const key of keyPriority) {
    const found = entries.find((e) => String(e.region || e.langue || e.lang || '').toLowerCase() === key);
    if (found && pick(found)) return pick(found);
  }
  const first = entries.find((e) => pick(e));
  return first ? pick(first) : '';
}

function pickObjectLocalized(obj, keyPriority) {
  if (!obj || typeof obj !== 'object') return '';
  for (const key of keyPriority) {
    const direct = Object.entries(obj).find(([k]) => k.toLowerCase().endsWith(`_${key.toLowerCase()}`) && String(obj[k] || '').trim());
    if (direct) return String(direct[1]).trim();
  }
  return '';
}

// Tous les noms connus d'un jeu (toutes régions), pour comparer sans être bloqué par le nom français.
function collectAllNames(jeu) {
  if (!jeu || typeof jeu !== 'object') return [];
  const names = [];
  const add = (s) => {
    const v = String(s || '').trim();
    if (v && !names.includes(v)) names.push(v);
  };
  const noms = jeu.noms;
  if (Array.isArray(noms)) {
    for (const n of noms) {
      if (n && typeof n === 'object') add(n.text || n.name || n.valeur);
      else if (typeof n === 'string') add(n);
    }
  } else if (noms && typeof noms === 'object') {
    for (const [k, v] of Object.entries(noms)) {
      if (typeof v === 'string' && v.trim()) add(v);
      else if (v && typeof v === 'object') add(v.text || v.name || v.valeur);
    }
  }
  if (typeof jeu.nom === 'string') add(jeu.nom);
  return names;
}

function extractName(jeu) {
  if (!jeu) return '';
  if (jeu.noms) {
    const fromArray = pickLocalized(jeu.noms, REGION_PRIORITY);
    if (fromArray) return fromArray;
    if (!Array.isArray(jeu.noms) && typeof jeu.noms === 'object') {
      const direct = pickObjectLocalized(jeu.noms, ['ss', 'fr', 'eu', 'us', 'en', 'jp', 'wor']);
      if (direct) return direct;
    }
  }
  if (jeu.nom && typeof jeu.nom === 'string') return jeu.nom.trim();
  const all = collectAllNames(jeu);
  return all[0] || '';
}

function extractSynopsis(jeu) {
  if (!jeu || !jeu.synopsis) return '';
  if (Array.isArray(jeu.synopsis)) {
    return pickLocalized(jeu.synopsis, ['fr', 'en', 'eu', 'us']);
  }
  if (typeof jeu.synopsis === 'object') {
    return pickObjectLocalized(jeu.synopsis, ['fr', 'en', 'eu', 'us']);
  }
  return typeof jeu.synopsis === 'string' ? jeu.synopsis.trim() : '';
}

function extractDate(jeu) {
  if (!jeu || !jeu.dates) return undefined;
  let raw = '';
  if (Array.isArray(jeu.dates)) {
    raw = pickLocalized(jeu.dates, REGION_PRIORITY);
  } else if (typeof jeu.dates === 'object') {
    raw = pickObjectLocalized(jeu.dates, REGION_PRIORITY);
  }
  const match = String(raw || '').match(/^(\d{4})(?:-(\d{2})-(\d{2}))?/);
  if (!match) return undefined;
  return match[2] && match[3] ? `${match[1]}-${match[2]}-${match[3]}` : undefined;
}

function extractGenres(jeu) {
  if (!jeu || !jeu.genres) return [];
  const list = asArray(jeu.genres);
  const names = [];
  for (const genre of list) {
    if (!genre) continue;
    if (typeof genre === 'string') {
      names.push(genre.trim());
      continue;
    }
    let name = '';
    if (genre.noms) {
      name = Array.isArray(genre.noms)
        ? pickLocalized(genre.noms, ['fr', 'en', 'eu', 'us'])
        : pickObjectLocalized(genre.noms, ['fr', 'en', 'eu', 'us']);
    }
    if (!name) name = genre.nom_fr || genre.nom_en || genre.nom || genre.name || '';
    if (name && typeof name === 'string') names.push(name.trim());
  }
  return Array.from(new Set(names.filter(Boolean))).slice(0, 5);
}

function extractMedias(jeu, wantedTypes, limit) {
  if (!jeu || !jeu.medias) return [];
  const entries = asArray(jeu.medias).filter((m) => m && typeof m === 'object');
  const out = [];
  for (const media of entries) {
    const type = String(media.type || '').trim();
    const url = String(media.url || '').trim();
    if (!type || !/^https?:\/\//i.test(url)) continue;
    if (!wantedTypes.some((w) => w.toLowerCase() === type.toLowerCase())) continue;
    out.push({ type, url, region: String(media.region || '').toLowerCase(), format: String(media.format || '').toLowerCase() });
  }
  // Trier par priorité de région, puis retirer les doublons d'URL
  const seen = new Set();
  const sorted = out
    .map((m, idx) => ({ ...m, _idx: idx }))
    .sort((a, b) => {
      const ra = REGION_PRIORITY.indexOf(a.region);
      const rb = REGION_PRIORITY.indexOf(b.region);
      return (ra === -1 ? 99 : ra) - (rb === -1 ? 99 : rb) || a._idx - b._idx;
    });
  const result = [];
  for (const m of sorted) {
    if (seen.has(m.url)) continue;
    seen.add(m.url);
    result.push(m);
    if (result.length >= limit) break;
  }
  return result;
}

// ---------------------------------------------------------------------------
// Correspondance des titres
// ---------------------------------------------------------------------------

function pickBestMatch(queryTitleOrList, jeux) {
  const queries = Array.isArray(queryTitleOrList) ? queryTitleOrList : [queryTitleOrList];
  let best = null;
  for (const jeu of jeux) {
    const names = collectAllNames(jeu);
    if (names.length === 0) names.push(extractName(jeu));
    const match = bestTitleScore(queries, names);
    if (match.score <= 0) continue;
    if (!best || match.score > best.score) {
      best = { jeu, name: match.name || extractName(jeu), score: match.score, query: match.query };
    }
  }
  return best;
}

function extractMetadata(jeu) {
  const result = {};
  const box = extractMedias(jeu, ['box-2D'], 1)[0];
  if (box) result.icon = box.url;
  const shots = extractMedias(jeu, ['ss'], 4).map((m) => m.url);
  if (shots.length > 0) result.screenshots = shots;
  const description = extractSynopsis(jeu);
  if (description) result.description = description;
  const genres = extractGenres(jeu);
  if (genres.length > 0) result.genres = genres;
  const releaseDate = extractDate(jeu);
  if (releaseDate) result.releaseDate = releaseDate;
  if (typeof jeu.developpeur === 'string' && jeu.developpeur.trim()) result.developers = [jeu.developpeur.trim()];
  if (typeof jeu.editeur === 'string' && jeu.editeur.trim()) result.publishers = [jeu.editeur.trim()];
  return result;
}

// ---------------------------------------------------------------------------
// Cache et boucle d'enrichissement
// ---------------------------------------------------------------------------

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

// Applique le cache à toutes les fiches (jeux, DLC, mises à jour).
function applyCacheToGames(games, cache) {
  let applied = 0;
  for (const game of games) {
    if (!game.titleId || game.titleId === 'N/A') continue;
    if (!SYSTEM_IDS[game.category]) continue;
    const entry = cache[`${game.category}:${game.titleId.toUpperCase()}`];
    if (!entry || entry.missing || !entry.icon) continue;
    // Ne remplace pas une jaquette officielle déjà présente (couverture PS3 ou Libretro).
    const iconIsDefault = !game.icon || String(game.icon).startsWith('https://images.unsplash.com/');
    if (iconIsDefault) {
      game.icon = entry.icon;
      game.iconSource = 'screenscraper';
      applied++;
    }
    if (game.npsType === 'Jeu') {
      if (entry.description) game.description = entry.description;
      if (Array.isArray(entry.genres) && entry.genres.length > 0) {
        const types = Array.isArray(game.genres) ? game.genres.slice(0, 1) : [];
        game.genres = Array.from(new Set([...types, ...entry.genres]));
      }
      if (entry.releaseDate) game.releaseDate = entry.releaseDate;
      if (Array.isArray(entry.screenshots) && entry.screenshots.length > 0) game.screenshots = entry.screenshots;
      if (Array.isArray(entry.developers) && entry.developers.length > 0) game.developers = entry.developers;
      if (Array.isArray(entry.publishers) && entry.publishers.length > 0) game.publishers = entry.publishers;
    }
  }
  return applied;
}

export async function enrichNpsWithScreenScraper(games, options = {}) {
  const cache = loadCache();
  const offline = options.offline === true || process.env.SCRAPE_OFFLINE === '1';

  if (offline) {
    const applied = applyCacheToGames(games, cache);
    const cachedOk = Object.values(cache).filter((v) => v && v.icon).length;
    console.log(`  ✓ ScreenScraper (cache hors ligne) : ${applied} fiches NoPayStation avec jaquette appliquée (${cachedOk} jaquettes en cache).`);
    return;
  }

  const cfg = getConfig();
  if (!cfg) {
    console.log('ℹ ScreenScraper : identifiants absents (SCREENSCRAPER_DEV_ID / SCREENSCRAPER_DEV_PASSWORD), scraping ignoré.');
    return;
  }

  let activeAuth = null;
  let authIndex = 0;
  let authFailed = false;
  let stopped = false;

  async function request(endpoint, query) {
    if (authFailed || stopped) return null;
    if (!activeAuth) {
      const auth = cfg.authPairs[authIndex];
      if (!auth) { authFailed = true; return null; }
      activeAuth = auth;
    }
    let result = await apiFetch(endpoint, activeAuth, query);
    if (isLoginError(result)) {
      // Essayer la combinaison suivante d'identifiants
      activeAuth = null;
      authIndex++;
      if (authIndex >= cfg.authPairs.length) {
        authFailed = true;
        console.warn('  ! ScreenScraper : identifiants refusés (vérifier SCREENSCRAPER_DEV_ID / SCREENSCRAPER_DEV_PASSWORD / SCREENSCRAPER_SS_ID / SCREENSCRAPER_SS_PASSWORD).');
        return null;
      }
      return request(endpoint, query);
    }
    return result;
  }

  // Un seul TID par plateforme pour les fiches "Jeux"
  const seenKeys = new Set();
  const targets = [];
  for (const game of games) {
    if (game.npsType !== 'Jeu') continue;
    const systemId = SYSTEM_IDS[game.category];
    if (!systemId) continue;
    if (!game.titleId || game.titleId === 'N/A') continue;
    const key = `${game.category}:${game.titleId.toUpperCase()}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    targets.push({ key, game, systemId });
  }

  if (targets.length === 0) return;

  // Un "introuvable" d'une ancienne version du cache est retenté avec la nouvelle recherche.
  const pending = targets.filter((t) => {
    const entry = cache[t.key];
    if (!entry) return true;
    if (entry.missing && entry.v !== CACHE_VERSION) return true;
    return false;
  });

  console.log(`\n  ScreenScraper : ${targets.length} jeux NoPayStation (${targets.length - pending.length} déjà en cache, ${pending.length} à rechercher, max ${cfg.maxPerRun} jeux ce run, ${cfg.maxQueries} requête(s) par jeu).`);

  let processed = 0;
  let lookedUp = 0;
  let requests = 0;
  const maxRequests = cfg.maxPerRun * cfg.maxQueries;

  try {
  for (const target of pending) {
    if (lookedUp >= cfg.maxPerRun || requests >= maxRequests || stopped || authFailed) break;
    const { key, game, systemId } = target;
    const allQueries = buildQueries(game.title);
    const queries = (allQueries.length > 0 ? allQueries : [cleanTitle(game.title)]).slice(0, cfg.maxQueries);

    let best = null;
    let hadError = false;

    for (const q of queries) {
      if (stopped || authFailed) break;
      requests++;
      const result = await request('jeuRecherche.php', { systemeid: systemId, recherche: q });
      if (!result) {
        if (authFailed) break;
        hadError = true;
        break;
      }
      await sleep(cfg.delayMs);
      if (result.networkError) {
        console.warn(`  ! ScreenScraper ${key} : erreur réseau (${result.message || 'inconnue'}), nouvel essai au prochain run.`);
        hadError = true;
        break;
      }
      if (result.rateLimited) {
        console.warn(`  ! ScreenScraper : limite ou serveur occupé (HTTP ${result.status}). Arrêt du scraping pour ce run, la suite au prochain run.`);
        stopped = true;
        break;
      }
      if (result.status === 404) continue;
      if (!result.ok) {
        console.warn(`  ! ScreenScraper ${key} : HTTP ${result.status}, non mis en cache.`);
        hadError = true;
        break;
      }
      const jeux = collectJeux(result.data);
      const match = pickBestMatch(allQueries, jeux);
      if (match && match.score >= 0.6) {
        best = match;
        break;
      }
    }

    if (authFailed || stopped) break;
    if (!best && hadError) continue;

    lookedUp++;
    if (best) {
      const meta = extractMetadata(best.jeu);
      if (meta.icon) {
        cache[key] = {
          v: CACHE_VERSION,
          ...meta,
          matchedTitle: best.name,
          matchedQuery: best.query,
          score: Number(best.score.toFixed(2)),
          checkedAt: new Date().toISOString(),
        };
      } else {
        cache[key] = { v: CACHE_VERSION, missing: true, matchedTitle: best.name, matchedQuery: best.query, score: Number(best.score.toFixed(2)), checkedAt: new Date().toISOString() };
      }
    } else {
      cache[key] = { v: CACHE_VERSION, missing: true, checkedAt: new Date().toISOString() };
    }

    processed++;
    const entry = cache[key];
    console.log(`  [SS +${processed}] (${lookedUp}/${Math.min(pending.length, cfg.maxPerRun)}) ${game.category} ${game.titleId} "${String(game.title).slice(0, 40)}" → ${entry.missing ? 'introuvable' : `OK "${entry.matchedTitle}" (${entry.score})`}`);

    if (processed % 25 === 0) saveCache(cache);
  }
  } catch (err) {
    // Une erreur inattendue ne doit jamais faire échouer le job : le cache est conservé.
    console.warn(`  ! ScreenScraper : erreur inattendue (${err && err.message ? err.message : err}). Arrêt du scraping pour ce run, cache sauvegardé.`);
  }

  saveCache(cache);

  const applied = applyCacheToGames(games, cache);
  const cachedOk = Object.values(cache).filter((v) => v && v.icon).length;
  console.log(`  ✓ ScreenScraper : ${applied} fiches NoPayStation avec jaquette appliquée (${cachedOk} jaquettes en cache).`);
  if (lookedUp < pending.length && !stopped && !authFailed) {
    console.log(`  ℹ ScreenScraper : plafond de ${cfg.maxPerRun} requêtes atteint pour ce run, la suite au prochain run.`);
  }
}

export const _internals = {
  normalizeForSearch: cleanTitle,
  normalizeComparable,
  titleScore,
  buildQueries,
  collectJeux,
  pickBestMatch,
  extractMetadata,
  extractName,
  collectAllNames,
  loadCache,
};

// ---------------------------------------------------------------------------
// Extraction tolérante de la réponse jeuRecherche (jeux sous response.jeux[])
// ---------------------------------------------------------------------------

function collectJeux(data) {
  const found = [];
  const seen = new Set();
  const add = (jeu) => {
    if (jeu && typeof jeu === 'object' && !Array.isArray(jeu) && !seen.has(jeu)) {
      seen.add(jeu);
      found.push(jeu);
    }
  };
  function walk(node, depth) {
    if (!node || typeof node !== 'object' || depth > 5) return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth + 1);
      return;
    }
    for (const key of Object.keys(node)) {
      const value = node[key];
      if (value === null || value === undefined) continue;
      if (key === 'jeux' || key === 'jeu') {
        const addCandidate = (item) => {
          if (!item || typeof item !== 'object') return;
          if (Array.isArray(item)) { item.forEach(addCandidate); return; }
          if (item.noms || item.medias || item.nom) add(item);
          else walk(item, depth + 1);
        };
        addCandidate(value);
      } else if (typeof value === 'object') {
        walk(value, depth + 1);
      }
    }
  }
  walk(data, 0);
  return found;
}
