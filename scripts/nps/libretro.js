// Enrichissement des fiches NoPayStation via les vignettes libretro-thumbnails.
// Source : https://github.com/libretro-thumbnails (miroir CDN : https://thumbnails.libretro.com)
// Aucun compte ni quota : la liste des fichiers d'une console est récupérée en un appel,
// puis la correspondance des noms se fait en local.
// Cache : .libretro_cache.json (versionné, pour retenter les introuvables après amélioration).

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { buildQueries, bestTitleScore, normalizeComparable } from './titles.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const CACHE_PATH = path.resolve(__dirname, '../../.libretro_cache.json');
const CACHE_VERSION = 1;
const CDN_BASE = 'https://thumbnails.libretro.com/';
const SCORE_THRESHOLD = 0.72;

// Une entrée par plateforme NoPayStation couverte par libretro-thumbnails.
// PSM (PlayStation Mobile) n'a pas de dépôt libretro.
const SYSTEMS = {
  PS3: { repo: 'Sony_-_PlayStation_3', folder: 'Sony - PlayStation 3' },
  PSP: { repo: 'Sony_-_PlayStation_Portable', folder: 'Sony - PlayStation Portable' },
  PSV: { repo: 'Sony_-_PlayStation_Vita', folder: 'Sony - PlayStation Vita' },
  PSX: { repo: 'Sony_-_PlayStation', folder: 'Sony - PlayStation' },
};

const REGION_ORDER = ['europe', 'france', 'usa', 'world', 'japan'];
const DEFAULT_ICON_PREFIX = 'https://images.unsplash.com/';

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

function regionRank(region) {
  const r = String(region || '').toLowerCase();
  if (!r) return 50;
  for (let i = 0; i < REGION_ORDER.length; i++) {
    if (r.split(/[,\s]+/).includes(REGION_ORDER[i])) return i;
  }
  return 40;
}

const KNOWN_REGION_RE = /europe|france|usa|us|world|japan|asia|korea|germany|spain|italy|australia|uk|canada|netherlands|sweden|russia|brazil|china|taiwan|en,|fr,|es,|pt,|de,|it,/i;

function parseFileName(fileName) {
  const withoutExt = fileName.replace(/\.[a-z0-9]+$/i, '');
  // Tous les groupes entre parenthèses sont retirés du titre (région, "Disc 1", langues...).
  const parens = Array.from(withoutExt.matchAll(/\(([^()]*)\)/g)).map((m) => m[1].trim()).filter(Boolean);
  const base = withoutExt.replace(/\s*\([^()]*\)/g, ' ').replace(/\s+/g, ' ').trim();
  const region = parens.find((p) => KNOWN_REGION_RE.test(p)) || parens[0] || '';
  return { base, region };
}

function cdnUrl(folder, subFolder, fileName) {
  return CDN_BASE + encodeURIComponent(folder).replace(/%20/g, '%20') + '/' + subFolder + '/' + encodeURIComponent(fileName).replace(/%20/g, '%20');
}

// Récupère l'arborescence d'un dépôt libretro en un appel (via l'API GitHub).
async function fetchRepoTree(repo) {
  const url = `https://api.github.com/repos/libretro-thumbnails/${repo}/git/trees/master?recursive=1`;
  const headers = {
    'User-Agent': 'evoX-Pegasus-Store/1.0',
    Accept: 'application/vnd.github+json',
  };
  const token = (process.env.GITHUB_TOKEN || '').trim();
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  if (data.truncated) {
    console.warn(`  ! libretro ${repo} : arborescence tronquée par l'API GitHub.`);
  }
  const files = [];
  for (const item of data.tree || []) {
    if (item.type !== 'blob') continue;
    const p = item.path;
    if (!p.endsWith('.png') && !p.endsWith('.PNG')) continue;
    if (!p.startsWith('Named_Boxarts/') && !p.startsWith('Named_Snaps/')) continue;
    files.push(p);
  }
  return files;
}

// Construit un index : noms normalisés, noms compacts et index inversé par mot.
function buildIndex(files, folder, subFolder) {
  const entries = [];
  const byNorm = new Map();
  const byCompact = new Map();
  const tokenIndex = new Map();

  for (const p of files) {
    if (!p.startsWith(subFolder + '/')) continue;
    const fileName = p.slice(subFolder.length + 1);
    const { base, region } = parseFileName(fileName);
    const norm = normalizeComparable(base);
    if (!norm) continue;
    const entry = {
      base,
      region,
      norm,
      compact: norm.replace(/ /g, ''),
      url: cdnUrl(folder, subFolder, fileName),
      tokens: norm.split(' ').filter(Boolean),
    };
    const id = entries.length;
    entries.push(entry);
    if (!byNorm.has(norm)) byNorm.set(norm, []);
    byNorm.get(norm).push(id);
    if (!byCompact.has(entry.compact)) byCompact.set(entry.compact, []);
    byCompact.get(entry.compact).push(id);
    for (const t of entry.tokens) {
      if (!tokenIndex.has(t)) tokenIndex.set(t, new Set());
      tokenIndex.get(t).add(id);
    }
  }
  return { entries, byNorm, byCompact, tokenIndex };
}

function pickBestEntry(ids, entries, regionPreferred) {
  // Parmi plusieurs fichiers du même nom, préférer la région (Europe, France, USA...).
  let best = null;
  for (const id of ids) {
    const e = entries[id];
    const rank = regionRank(e.region);
    if (!best || rank < best.rank) best = { id, rank };
  }
  return best ? best.id : null;
}

function matchIndex(index, queryTitles) {
  if (!index || index.entries.length === 0) return null;
  const queries = (queryTitles || []).filter(Boolean);
  if (queries.length === 0) return null;

  // 1. Correspondance exacte (nom normalisé ou nom sans espaces)
  for (const q of queries) {
    const norm = normalizeComparable(q);
    if (!norm) continue;
    const exact = index.byNorm.get(norm);
    if (exact && exact.length > 0) {
      const id = pickBestEntry(exact, index.entries);
      return { entry: index.entries[id], score: 1, query: q };
    }
    const compact = index.byCompact.get(norm.replace(/ /g, ''));
    if (compact && compact.length > 0) {
      const id = pickBestEntry(compact, index.entries);
      return { entry: index.entries[id], score: 0.99, query: q };
    }
  }

  // 2. Correspondance approchée : candidats qui partagent au moins un mot
  const candidateIds = new Set();
  for (const q of queries) {
    const norm = normalizeComparable(q);
    for (const t of norm.split(' ').filter(Boolean)) {
      const ids = index.tokenIndex.get(t);
      if (ids) ids.forEach((id) => candidateIds.add(id));
    }
  }
  if (candidateIds.size === 0) return null;

  let best = null;
  for (const id of candidateIds) {
    const entry = index.entries[id];
    const match = bestTitleScore(queries, [entry.base]);
    if (match.score < SCORE_THRESHOLD) continue;
    const rank = regionRank(entry.region);
    if (!best || match.score > best.score || (match.score === best.score && rank < best.rank)) {
      best = { entry, score: match.score, query: match.query, rank };
    }
  }
  return best ? { entry: best.entry, score: best.score, query: best.query } : null;
}

function baseKey(game) {
  return `${game.category}:${String(game.titleId || '').toUpperCase()}`;
}

// Applique le cache .libretro_cache.json : seulement là où aucune jaquette n'existe déjà.
function applyLibretroCache(games, cache) {
  let covers = 0;
  let shots = 0;
  for (const game of games) {
    if (!game.titleId || game.titleId === 'N/A') continue;
    if (!SYSTEMS[game.category]) continue;
    const entry = cache[baseKey(game)];
    if (!entry) continue;
    const iconIsDefault = !game.icon || String(game.icon).startsWith(DEFAULT_ICON_PREFIX);
    if (entry.icon && iconIsDefault) {
      game.icon = entry.icon;
      game.iconSource = 'libretro';
      covers++;
    }
    if (game.npsType === 'Jeu' && Array.isArray(entry.screenshots) && entry.screenshots.length > 0) {
      if (!Array.isArray(game.screenshots) || game.screenshots.length === 0) {
        game.screenshots = entry.screenshots;
        shots++;
      }
    }
  }
  return { covers, shots };
}

export async function enrichNpsWithLibretro(games, options = {}) {
  const cache = loadCache();
  const offline = options.offline === true || process.env.SCRAPE_OFFLINE === '1';

  if (offline) {
    const { covers, shots } = applyLibretroCache(games, cache);
    const cachedOk = Object.values(cache).filter((v) => v && v.icon).length;
    console.log(`  ✓ Libretro (cache hors ligne) : ${covers} jaquettes et ${shots} lots de captures appliqués (${cachedOk} jaquettes en cache).`);
    return;
  }

  // Cibles : un seul TID par plateforme pour les fiches "Jeux"
  const seenKeys = new Set();
  const targetsByPlatform = new Map();
  for (const game of games) {
    if (game.npsType !== 'Jeu') continue;
    if (!SYSTEMS[game.category]) continue;
    if (!game.titleId || game.titleId === 'N/A') continue;
    const key = baseKey(game);
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    if (!targetsByPlatform.has(game.category)) targetsByPlatform.set(game.category, []);
    targetsByPlatform.get(game.category).push({ key, game });
  }

  if (targetsByPlatform.size === 0) return;

  console.log(`\n  Libretro : ${seenKeys.size} jeux NoPayStation à faire correspondre (${targetsByPlatform.size} console(s)).`);

  const now = new Date().toISOString();
  for (const [platform, targets] of targetsByPlatform.entries()) {
    const system = SYSTEMS[platform];
    let files;
    try {
      files = await fetchRepoTree(system.repo);
    } catch (err) {
      console.warn(`  ! libretro ${platform} (${system.repo}) : ${err.message}, ignoré pour ce run.`);
      continue;
    }

    const boxIndex = buildIndex(files, system.folder, 'Named_Boxarts');
    const snapIndex = buildIndex(files, system.folder, 'Named_Snaps');

    let ok = 0;
    let miss = 0;
    for (const { key, game } of targets) {
      const prev = cache[key];
      if (prev && !prev.missing && prev.v === CACHE_VERSION) { ok++; continue; }
      if (prev && prev.missing && prev.v === CACHE_VERSION) { miss++; continue; }

      const queries = buildQueries(game.title);
      const box = matchIndex(boxIndex, queries);
      const snap = snapIndex.entries.length > 0 ? matchIndex(snapIndex, queries) : null;

      const entry = { v: CACHE_VERSION, checkedAt: now };
      if (box) {
        entry.icon = box.entry.url;
        entry.matchedTitle = box.entry.base;
        entry.score = Number(box.score.toFixed(2));
        entry.query = box.query;
      } else if (snap) {
        // Pas de jaquette dans libretro : la capture sert de jaquette de secours.
        entry.icon = snap.entry.url;
        entry.iconFromSnap = true;
        entry.matchedTitle = snap.entry.base;
        entry.score = Number(snap.score.toFixed(2));
        entry.query = snap.query;
      }
      if (snap) {
        entry.screenshots = [snap.entry.url];
      }
      if (!entry.icon) {
        entry.missing = true;
        miss++;
      } else {
        ok++;
      }
      cache[key] = entry;
    }

    saveCache(cache);
    console.log(`  ✓ libretro ${platform} : ${boxIndex.entries.length} jaquettes, ${snapIndex.entries.length} captures — ${ok} jeux trouvés, ${miss} introuvables.`);
  }

  saveCache(cache);
  const { covers, shots } = applyLibretroCache(games, cache);
  const cachedOk = Object.values(cache).filter((v) => v && v.icon).length;
  console.log(`  ✓ Libretro : ${covers} jaquettes et ${shots} lots de captures appliqués (${cachedOk} jaquettes en cache).`);
}

export const _internals = {
  SYSTEMS,
  parseFileName,
  normalizeComparable,
  buildIndex,
  matchIndex,
  buildQueries,
};
