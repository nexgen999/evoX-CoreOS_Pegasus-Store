/**
 * evoX CoreOS - Pegasus Hub Store
 * Script de normalisation et d'enrichissement automatique RAWG.io
 * 
 * Usage:
 *   node scripts/build-catalog.js
 *   RAWG_API_KEY="votre_cle_rawg" node scripts/build-catalog.js
 */

import fs from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';
import { enrichNpsWithScreenScraper } from './nps/screenscraper.js';
import { enrichNpsWithLibretro } from './nps/libretro.js';
import { enrichNpsWithSteamGridDB } from './nps/steamgriddb.js';
import { cleanTitle, stripEditionSuffix, stripSubtitle, normalizeComparable } from './nps/titles.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const RAWG_API_KEY = process.env.RAWG_API_KEY || process.env.RAWG_TOKEN || '';

// Mode de travail :
//   all (défaut)    : tout faire en local (catalogues + scrapers en ligne)
//   rawg            : job RAWG uniquement (écrit .rawg_cache.json)
//   screenscraper   : job ScreenScraper NoPayStation uniquement (écrit .screenscraper_cache.json)
//   libretro        : job Libretro NoPayStation uniquement (écrit .libretro_cache.json)
//   steamgriddb     : job SteamGridDB NoPayStation uniquement (écrit .steamgriddb_cache.json)
//   build           : job final, aucun scraping réseau (applique seulement les caches)
const SCRAPE_MODE = (process.env.SCRAPE_MODE || 'all').trim().toLowerCase();
const IS_BUILD_ONLY = SCRAPE_MODE === 'build';
const CAN_FETCH_RAWG = SCRAPE_MODE === 'all' || SCRAPE_MODE === 'rawg';
// Plafond de nouveaux jeux RAWG par run : protège le quota et la durée du job.
const RAWG_MAX_PER_RUN_RAW = Number(process.env.RAWG_MAX_PER_RUN);
const RAWG_MAX_PER_RUN = Number.isFinite(RAWG_MAX_PER_RUN_RAW) && RAWG_MAX_PER_RUN_RAW > 0 ? Math.floor(RAWG_MAX_PER_RUN_RAW) : 400;

const SOURCES = [
  {
    id: 'blackbox',
    name: 'BlackBox Catalog',
    isGameCatalog: true,
    urls: [
      'https://nexgen999.github.io/evoX-CoreOS/json/pegasus-dl/blackbox_catalog.json',
      'https://raw.githubusercontent.com/nexgen999/evoX-CoreOS/main/json/pegasus-dl/blackbox_catalog.json'
    ]
  },
  {
    id: 'pippo',
    name: 'Pippo Catalog',
    isGameCatalog: true,
    urls: [
      'https://nexgen999.github.io/evoX-CoreOS/json/pegasus-dl/pippo.json'
    ]
  },
  {
    id: 'dlps',
    name: 'DLPS Catalog',
    isGameCatalog: true,
    urls: [
      'https://nexgen999.github.io/evoX-CoreOS/json/pegasus-dl/dlps.json'
    ]
  },
  {
    id: 'pfs',
    name: 'PFS Catalog',
    isGameCatalog: true,
    urls: [
      'https://nexgen999.github.io/evoX-CoreOS/json/pegasus-dl/pfs.json'
    ]
  },
  {
    id: 'superpsx',
    name: 'SuperPSX Catalog',
    isGameCatalog: true,
    urls: [
      'https://pegasus-dl.dev/catalogs/superpsx.json'
    ]
  },
  {
    id: 'padrino',
    name: 'Padrino Store',
    isGameCatalog: true,
    urls: [
      'https://pegasus-dl.dev/catalogs/padrino-store.json'
    ]
  },
  {
    id: 'evox',
    name: 'evoX-CoreOS APPS',
    isGameCatalog: false,
    urls: [
      'https://nexgen999.github.io/evoX-CoreOS/json/pegasus-dl/catalog.json'
    ]
  },
  {
    id: 'homebrew',
    name: 'Prospero Store',
    isGameCatalog: false,
    urls: [
      'https://prosperostore.net/catalog/v1.json'
    ]
  }
];

function parseSizeBytes(val) {
  if (!val) return 0;
  if (typeof val === 'number') return val;
  const str = String(val).toUpperCase().trim();
  const num = parseFloat(str);
  if (isNaN(num)) return 0;
  if (str.includes('TB')) return num * 1024 * 1024 * 1024 * 1024;
  if (str.includes('GB')) return num * 1024 * 1024 * 1024;
  if (str.includes('MB')) return num * 1024 * 1024;
  if (str.includes('KB')) return num * 1024;
  return num;
}

function formatSize(val) {
  if (!val || val === 'N/A' || val === 'Inconnu') return 'Inconnu';
  if (typeof val === 'string' && (val.includes('GB') || val.includes('MB') || val.includes('KB') || val.includes('TB'))) {
    return val;
  }
  let n = Number(val);
  if (isNaN(n) || n <= 0) return 'Inconnu';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return n.toFixed(n >= 100 ? 0 : 1) + ' ' + units[i];
}

function cleanGameTitle(raw) {
  if (!raw) return 'Titre Inconnu';
  return raw
    .replace(/\[(CUSA|PPSA|NPUB|NPEB|NPUA|NPEA|BCES|BCUS|BLES|BLUS|ULES|ULUS)[0-9]+\]/gi, '')
    .replace(/\s*-\s*(v[0-9.]+|v1\.[0-9]+|Backport|DLC|Update).*/i, '')
    .replace(/\s*\((PS5|PS4|PS3|USA|EUR|JPN|World|v[0-9.]+)\)/gi, '')
    .replace(/\.(pkg|fpkg|zip|rar|tar\.gz)$/i, '')
    .trim() || raw;
}

function isImageAsset(url) {
  if (!url) return false;
  const lower = url.toLowerCase();
  if (/\.(png|jpg|jpeg|webp|gif|svg)(\?|#|$)/i.test(lower)) return true;
  if (/\/api\/posters\//i.test(lower)) return true;
  if (/originalposterurl/i.test(lower)) return true;
  if (/\/(media|images|screenshots|psn)\//i.test(lower)) return true;
  return false;
}

function extractAllLinks(obj, defaultTitle) {
  const rawLinks = [];
  const ignoredKeys = [
    'source_repo', 'downloadsource', 'download_source', 'icon_url', 'posterurl', 'poster_url',
    'poster', 'image', 'cover', 'banner', 'page', 'icon', 'metadataurl', 'metadata_url', 'thumbnail',
    'coverfallback', 'herofallback', 'background_image',
    'originalposterurl', 'media', 'images', 'screenshots', 'psn'
  ];

  function walk(data, currentLabel = '') {
    if (!data) return;

    if (typeof data === 'string') {
      const trimmed = data.trim();
      if ((trimmed.startsWith('http://') || trimmed.startsWith('https://')) && !isImageAsset(trimmed)) {
        const splitUrls = trimmed.split(/[\n,\s]+/);
        splitUrls.forEach(url => {
          if ((url.startsWith('http://') || url.startsWith('https://')) && !isImageAsset(url)) {
            rawLinks.push({ url, name: currentLabel || defaultTitle || 'Fichier' });
          }
        });
      }
      return;
    }

    if (Array.isArray(data)) {
      data.forEach(item => walk(item, currentLabel));
      return;
    }

    if (typeof data === 'object') {
      const labelLower = currentLabel.toLowerCase();
      if (ignoredKeys.includes(labelLower)) return;

      const directUrl = data.url || data.link || data.download_url || data.downloadUrl || data.pkg_url || data.path || data.artifact_url;
      const itemName = data.name || data.filename || data.title || data.label || data.version || currentLabel || defaultTitle;

      if (typeof directUrl === 'string' && !isImageAsset(directUrl)) {
        walk(directUrl, itemName);
      }

      const targetKeys = ['links', 'downloadLinks', 'urls', 'download_urls', 'files', 'assets', 'versions', 'releases', 'downloads', 'attachments', 'mirrors'];
      for (const key of targetKeys) {
        if (data[key]) walk(data[key], currentLabel);
      }

      for (const k in data) {
        if (ignoredKeys.includes(k.toLowerCase())) continue;
        if (typeof data[k] === 'string' || typeof data[k] === 'object') {
          walk(data[k], k);
        }
      }
    }
  }

  walk(obj);

  const seen = new Set();
  const result = [];

  for (const item of rawLinks) {
    if (!item.url || seen.has(item.url)) continue;

    const lowerCheck = (item.name + ' ' + item.url).toLowerCase();
    if (lowerCheck.includes('coverfallback') || lowerCheck.includes('herofallback')) continue;

    seen.add(item.url);

    const urlFileName = item.url.split('/').pop()?.split('?')[0] || '';
    const name = item.name && item.name !== defaultTitle ? item.name : (urlFileName || defaultTitle || 'Télécharger');
    const lower = (name + ' ' + item.url).toLowerCase();

    let type = 'Base Game';
    if (lower.includes('backport')) type = 'Backport';
    else if (lower.includes('dlc') || lower.includes('expansion')) type = 'DLC';
    else if (lower.includes('update') || lower.includes('patch') || lower.includes('v1.')) type = 'Update';
    else if (lower.includes('homebrew') || lower.includes('.pkg') || lower.includes('.elf') || lower.includes('.bin')) type = 'Homebrew';

    result.push({
      name,
      url: item.url,
      type
    });
  }

  return result;
}

function normalizeItem(x, index, catalogId, catalogName) {
  const title = x.name || x.title || x.app_name || x.game_name || 'Titre Inconnu';
  const rawId = x.id || x.titleId || x.title_id || x.gameId || x.game_id || x.pkg_id || '';
  const cleanId = rawId ? String(rawId).trim().split('-')[0].toUpperCase() : 'N/A';
  const rawSize = x.sizeBytes || x.size || x.file_size || x.package_size;
  const version = x.version || x.app_ver || 'v1.00';

  let img = x.cover || x.poster || x.image || x.posterUrl || x.icon_url || x.icon || '';
  if (img && !img.startsWith('http') && !img.startsWith('data:')) {
    img = 'https://raw.githubusercontent.com/BlackBoxPS5/blackbox/main/catalog/' + img.replace(/^\/+/, '');
  }

  const links = extractAllLinks(x, title);
  let category = cleanId.startsWith('PPSA')
    ? 'PS5'
    : cleanId.startsWith('CUSA')
    ? 'PS4'
    : (x.platform || x.region || (x.category && x.category !== 'game' && x.category !== 'Games / Apps' ? x.category : 'PS5'));
  if (catalogId === 'homebrew' || catalogId === 'evox' || x.category === 'homebrew-games' || x.category === 'utilities') {
    category = 'Homebrew';
  }

  const genres = [];
  if (Array.isArray(x.genres)) {
    x.genres.forEach(g => genres.push(typeof g === 'string' ? g : g.name));
  } else if (typeof x.genre === 'string') {
    genres.push(...x.genre.split(/[,/]/).map(s => s.trim()));
  }

  return {
    id: `${catalogId}-${cleanId !== 'N/A' ? cleanId : 'ITEM'}-${index}-${title.toLowerCase().replace(/[^a-z0-9]/g, '')}`,
    titleId: cleanId,
    title,
    normalizedTitle: cleanGameTitle(title),
    category,
    catalogSource: catalogId,
    catalogSourceName: catalogName,
    version,
    size: formatSize(rawSize),
    sizeBytes: parseSizeBytes(rawSize),
    releaseDate: x.release_date || x.releaseDate || undefined,
    rating: typeof x.rating === 'number' ? x.rating : undefined,
    metacritic: typeof x.metacritic === 'number' ? x.metacritic : undefined,
    genres: genres.length > 0 ? genres : [category],
    icon: img || 'https://images.unsplash.com/photo-1550745165-9bc0b252726f?q=80&w=400&auto=format&fit=crop',
    banner: x.banner || x.background_image || undefined,
    description: x.description || x.summary || x.about || '',
    links,
    hasUpdates: links.some(l => l.type === 'Update' || l.type === 'DLC'),
  };
}

async function enrichWithRawg(game, apiKey) {
  if (!apiKey) return null;
  // NEVER scan homebrew / app catalogs!
  if (game.catalogSource === 'homebrew' || game.catalogSource === 'evox' || game.catalogSource === 'ps3' || game.catalogSource.startsWith('nps') || game.category === 'Homebrew') {
    return null;
  }

  const searchTitle = game.normalizedTitle || game.title;
  try {
    const searchUrl = `https://api.rawg.io/api/games?key=${encodeURIComponent(apiKey)}&search=${encodeURIComponent(searchTitle)}&page_size=1`;
    const res = await fetch(searchUrl);
    if (!res.ok) return null;
    const data = await res.json();
    if (!data.results || data.results.length === 0) return null;

    const hit = data.results[0];

    // Fetch detailed info
    let descriptionRaw = '';
    let developers = [];
    let publishers = [];
    let esrb = '';
    let playtime = 0;
    let website = '';
    let redditUrl = '';
    let metacriticUrl = '';
    let tags = [];

    try {
      const detailRes = await fetch(`https://api.rawg.io/api/games/${hit.id}?key=${encodeURIComponent(apiKey)}`);
      if (detailRes.ok) {
        const detail = await detailRes.json();
        descriptionRaw = detail.description_raw || detail.description || '';
        developers = detail.developers?.map(d => d.name) || [];
        publishers = detail.publishers?.map(p => p.name) || [];
        esrb = detail.esrb_rating?.name || '';
        playtime = detail.playtime || 0;
        website = detail.website || '';
        redditUrl = detail.reddit_url || '';
        metacriticUrl = detail.metacritic_url || '';
        tags = detail.tags?.slice(0, 6).map(t => t.name) || [];
      }
    } catch {
      // ignore
    }

    // Screenshots
    let screenshots = hit.short_screenshots?.map(s => s.image) || [];

    return {
      rawgId: hit.id,
      rawgSlug: hit.slug,
      releaseDate: hit.released,
      rating: hit.rating,
      metacritic: hit.metacritic,
      metacriticUrl: metacriticUrl || undefined,
      banner: hit.background_image,
      genres: hit.genres?.map(g => g.name) || [],
      developers: developers.length > 0 ? developers : undefined,
      publishers: publishers.length > 0 ? publishers : undefined,
      esrb: esrb || undefined,
      playtime: playtime > 0 ? playtime : undefined,
      website: website || undefined,
      redditUrl: redditUrl || undefined,
      tags: tags.length > 0 ? tags : undefined,
      screenshots: screenshots.length > 0 ? screenshots : undefined,
      description: descriptionRaw || undefined,
      enrichedAt: new Date().toISOString()
    };
  } catch (e) {
    return null;
  }
}

const PS3_GENRE_DEFS = [
  'Action', 'Adventure', 'Shooter', 'RPG', 'Strategy', 'Puzzle', 'Platform',
  'Racing', 'Sports', 'Simulator', 'Arcade', 'Music', 'Casual',
];
const PS3_COVER_BASE = 'https://raw.githubusercontent.com/PS3-Pro/PSN-Content/master/resources/database/covers/uncompressed/';

function ps3Genres(mask) {
  const list = [];
  if (typeof mask === 'number') {
    PS3_GENRE_DEFS.forEach((name, i) => {
      if (mask & (1 << i)) list.push(name);
    });
  }
  return list;
}

function buildPs3Games() {
  const builder = path.resolve(__dirname, 'ps3/catalog/build_catalog.mjs');
  const jsonlPath = path.resolve(__dirname, 'ps3/data/catalog.jsonl');
  if (!fs.existsSync(builder)) {
    console.warn('  ⚠️ Script PS3 introuvable, catalogue PS3 ignoré.');
    return [];
  }
  try {
    execFileSync(process.execPath, [builder, '--refresh'], {
      stdio: ['ignore', 'ignore', 'inherit'],
      timeout: 240000,
      env: process.env,
    });
  } catch (err) {
    console.warn(`  ⚠️ Échec de la génération du catalogue PS3 : ${err.message}`);
    return [];
  }
  if (!fs.existsSync(jsonlPath)) return [];

  const lines = fs.readFileSync(jsonlPath, 'utf8').split(/\r?\n/).filter(l => l.trim());
  const games = [];

  lines.forEach((line, index) => {
    let e;
    try { e = JSON.parse(line); } catch { return; }
    const variants = Array.isArray(e.v) ? e.v.filter(v => v && v.u) : [];
    if (!e.t || variants.length === 0) return;

    const coverVariant = variants.find(v => v.cv && v.tid) || variants.find(v => v.cu) || variants[0];
    const cover = coverVariant && coverVariant.cv && coverVariant.tid
      ? PS3_COVER_BASE + coverVariant.tid + '.JPG'
      : (coverVariant && coverVariant.cu) || '';
    const sizeVariant = variants.reduce((best, v) => ((v.sz || 0) > (best.sz || 0) ? v : best), variants[0]);
    const regions = Array.from(new Set(variants.map(v => v.r).filter(Boolean)));

    const links = [];
    variants.forEach(v => {
      if (!v.u) return;
      links.push({
        name: `${e.t} (${v.r || 'PS3'})`,
        url: v.u,
        type: 'Base Game',
        size: formatSize(v.sz),
      });
      if (Array.isArray(v.dlc)) {
        v.dlc.forEach(d => {
          if (!d || !d.u) return;
          links.push({
            name: `DLC - ${d.n || 'Contenu additionnel'}`,
            url: d.u,
            type: 'DLC',
            size: formatSize(d.sz),
          });
        });
      }
    });
    if (links.length === 0) return;

    const genres = ps3Genres(e.g);
    const title = String(e.t).trim();
    const primary = coverVariant || variants[0];

    games.push({
      id: `ps3-${primary.tid || e.id || 'ITEM'}-${index}-${title.toLowerCase().replace(/[^a-z0-9]/g, '')}`,
      titleId: primary.tid || 'N/A',
      title,
      normalizedTitle: cleanGameTitle(title),
      category: 'PS3',
      catalogSource: 'ps3',
      catalogSourceName: 'PS3 Store',
      version: 'v1.00',
      size: formatSize(sizeVariant.sz),
      sizeBytes: Number(sizeVariant.sz) || 0,
      releaseDate: primary.d || undefined,
      genres: genres.length > 0 ? genres : ['PS3'],
      icon: cover || 'https://images.unsplash.com/photo-1550745165-9bc0b252726f?q=80&w=400&auto=format&fit=crop',
      description: `Jeu PlayStation 3${regions.length > 0 ? ' (' + regions.join('/') + ')' : ''}.`,
      links,
      hasUpdates: links.some(l => l.type === 'DLC'),
    });
  });

  return games;
}

// NoPayStation (nopaystation.com) : listes TSV publiques. Les listes DEMOS sont exclues.
const NPS_SUB_LABELS = { games: 'Jeux', dlc: 'DLC', updates: 'Mises à jour' };
const NPS_SOURCES = [
  { file: 'PS3_GAMES.tsv', platform: 'PS3', type: 'Jeu', sub: 'games' },
  { file: 'PS3_DLCS.tsv', platform: 'PS3', type: 'DLC', sub: 'dlc' },
  { file: 'PSV_GAMES.tsv', platform: 'PSV', type: 'Jeu', sub: 'games' },
  { file: 'PSV_DLCS.tsv', platform: 'PSV', type: 'DLC', sub: 'dlc' },
  { file: 'PSV_UPDATES.tsv', platform: 'PSV', type: 'Mise à jour', sub: 'updates' },
  { file: 'PSP_GAMES.tsv', platform: 'PSP', type: 'Jeu', sub: 'games' },
  { file: 'PSP_DLCS.tsv', platform: 'PSP', type: 'DLC', sub: 'dlc' },
  { file: 'PSP_UPDATES.tsv', platform: 'PSP', type: 'Mise à jour', sub: 'updates' },
  { file: 'PSX_GAMES.tsv', platform: 'PSX', type: 'Jeu', sub: 'games' },
  { file: 'PSM_GAMES.tsv', platform: 'PSM', type: 'Jeu', sub: 'games' },
];

// Un fichier par plateforme ET par type (jeux / DLC / mises à jour).
const NPS_SUBCATALOGS = [
  { id: 'nps-ps3-games', platform: 'PS3', sub: 'games' },
  { id: 'nps-ps3-dlc', platform: 'PS3', sub: 'dlc' },
  { id: 'nps-psv-games', platform: 'PSV', sub: 'games' },
  { id: 'nps-psv-dlc', platform: 'PSV', sub: 'dlc' },
  { id: 'nps-psv-updates', platform: 'PSV', sub: 'updates' },
  { id: 'nps-psp-games', platform: 'PSP', sub: 'games' },
  { id: 'nps-psp-dlc', platform: 'PSP', sub: 'dlc' },
  { id: 'nps-psp-updates', platform: 'PSP', sub: 'updates' },
  { id: 'nps-psx-games', platform: 'PSX', sub: 'games' },
  { id: 'nps-psm-games', platform: 'PSM', sub: 'games' },
];

function parseTsv(text) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter(l => l.trim());
  if (lines.length === 0) return [];
  const header = lines.shift().split('\t').map(s => s.trim());
  return lines.map(line => {
    const cells = line.split('\t');
    const row = {};
    header.forEach((key, i) => { row[key] = (cells[i] || '').trim(); });
    return row;
  });
}

function loadPs3CoverMaps() {
  const covers = new Set();
  const igdb = {};
  const byName = new Map();
  try {
    const coversPath = path.resolve(__dirname, 'ps3/data/src/covers-index.tsv');
    if (fs.existsSync(coversPath)) {
      fs.readFileSync(coversPath, 'utf8').split(/\r?\n/).forEach(s => { const t = s.trim().toUpperCase(); if (t) covers.add(t); });
    }
  } catch {}
  try {
    const igdbPath = path.resolve(__dirname, 'ps3/data/src/igdb-details.json');
    if (fs.existsSync(igdbPath)) {
      const data = JSON.parse(fs.readFileSync(igdbPath, 'utf8'));
      Object.assign(igdb, data.games || {});
    }
  } catch {}
  // Index nom -> TID(s) couverts par le dossier covers/ de PSN-Content, pour retrouver
  // la jaquette officielle d'un jeu sous le TID d'une autre région.
  try {
    const gamesPath = path.resolve(__dirname, 'ps3/data/src/games.tsv');
    if (fs.existsSync(gamesPath)) {
      for (const row of parseTsv(fs.readFileSync(gamesPath, 'utf8'))) {
        const tid = (row['Title ID'] || '').trim().toUpperCase();
        const name = row['Name'] || '';
        if (!tid || !name || !covers.has(tid)) continue;
        const region = (row['Region'] || '').trim().toUpperCase();
        const cleaned = cleanTitle(name);
        const keys = new Set([
          normalizeComparable(cleaned),
          normalizeComparable(stripEditionSuffix(cleaned)),
          normalizeComparable(stripSubtitle(stripEditionSuffix(cleaned))),
        ]);
        for (const key of keys) {
          if (!key) continue;
          if (!byName.has(key)) byName.set(key, []);
          const list = byName.get(key);
          if (!list.some((x) => x.tid === tid)) list.push({ tid, region });
        }
      }
    }
  } catch {}
  return { covers, igdb, byName };
}

function ps3RegionKey(region) {
  const r = String(region || '').trim().toUpperCase();
  if (r === 'USA' || r === 'US') return 'US';
  if (r === 'EUROPE' || r === 'EU' || r === 'UK') return 'EU';
  if (r === 'JAPAN' || r === 'JP') return 'JP';
  return r;
}

function ps3CoverFor(tid, maps, title = '', region = '') {
  if (!tid) return '';
  if (maps.covers.has(tid)) return PS3_COVER_BASE + tid + '.JPG';
  // Repli : même nom de jeu sous un TID couvert (autre région), jaquette officielle PSN-Content.
  if (maps.byName && title) {
    const cleaned = cleanTitle(title);
    const keys = [
      normalizeComparable(cleaned),
      normalizeComparable(stripEditionSuffix(cleaned)),
      normalizeComparable(stripSubtitle(stripEditionSuffix(cleaned))),
    ];
    const wantRegion = ps3RegionKey(region);
    for (const key of keys) {
      const list = maps.byName.get(key);
      if (!list || list.length === 0) continue;
      const sameRegion = wantRegion ? list.find((x) => x.region === wantRegion) : null;
      return PS3_COVER_BASE + (sameRegion || list[0]).tid + '.JPG';
    }
  }
  const entry = maps.igdb[tid];
  return (entry && entry[2] && entry[2].cover) || '';
}

const NPS_DEFAULT_ICON = 'https://images.unsplash.com/photo-1550745165-9bc0b252726f?q=80&w=400&auto=format&fit=crop';

async function buildNpsGames() {
  const games = [];
  const ps3Maps = loadPs3CoverMaps();

  for (const src of NPS_SOURCES) {
    const url = `https://nopaystation.com/tsv/${src.file}`;
    let rows = [];
    try {
      const res = await fetch(url, { headers: { 'User-Agent': 'evoX-Hub-Store-Build/1.0' } });
      if (!res.ok) {
        console.warn(`  ! ${src.file} : HTTP ${res.status}`);
        continue;
      }
      rows = parseTsv(await res.text());
    } catch (err) {
      console.warn(`  ! ${src.file} : ${err.message}`);
      continue;
    }

    let kept = 0;
    rows.forEach((row, index) => {
      const pkgUrl = row['PKG direct link'] || '';
      if (!/^https?:\/\//i.test(pkgUrl)) return;
      const title = row['Name'] || '';
      const tid = row['Title ID'] || 'N/A';
      if (!title) return;
      const region = row['Region'] || '';
      const rawRap = (row['RAP'] || '').trim();
      const rap = /^[0-9a-f]{32}$/i.test(rawRap) ? rawRap.toUpperCase() : undefined;
      const sizeBytes = Number(row['File Size']) || 0;
      const rawVersion = row['App Version'] || row['Update Version'] || '';
      const version = rawVersion ? (rawVersion.startsWith('v') ? rawVersion : 'v' + rawVersion) : 'v1.00';
      const rawDate = row['Last Modification Date'] || '';
      const releaseDate = /^\d{4}-\d{2}-\d{2}/.test(rawDate) ? rawDate.slice(0, 10) : undefined;
      const genres = [src.type];
      if (row['Type'] && !genres.includes(row['Type'])) genres.push(row['Type']);

      const linkType = src.type === 'Jeu' ? 'Base Game' : src.type === 'Mise à jour' ? 'Update' : src.type === 'DLC' ? 'DLC' : 'Fichier';
      const links = [{
        name: `${title}${region ? ' (' + region + ')' : ''}`,
        url: pkgUrl,
        type: linkType,
        size: formatSize(sizeBytes),
        version: version !== 'v1.00' ? version : undefined,
      }];

      const icon = src.platform === 'PS3' ? (ps3CoverFor(tid, ps3Maps, title, region) || NPS_DEFAULT_ICON) : NPS_DEFAULT_ICON;
      const iconSource = src.platform === 'PS3' && icon && icon !== NPS_DEFAULT_ICON ? 'ps3-cover' : undefined;
      const sourceId = `nps-${src.platform.toLowerCase()}-${src.sub}`;
      const subLabel = NPS_SUB_LABELS[src.sub] || src.sub;

      games.push({
        id: `${sourceId}-${tid}-${index}-${title.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 40)}`,
        titleId: tid,
        npsType: src.type,
        rap,
        title,
        normalizedTitle: cleanGameTitle(title),
        category: src.platform,
        catalogSource: sourceId,
        catalogSourceName: `NoPayStation ${src.platform} · ${subLabel}`,
        version,
        size: formatSize(sizeBytes),
        sizeBytes,
        releaseDate,
        genres,
        icon,
        iconSource,
        description: `${src.type} ${src.platform} NoPayStation${region ? ' (' + region + ')' : ''}.`,
        links,
        hasUpdates: src.type === 'Mise à jour' || src.type === 'DLC',
      });
      kept++;
    });
    console.log(`  ✓ ${src.file} : ${kept} entrées avec lien PKG direct (${rows.length} lignes).`);
  }

  return games;
}

async function main() {
  console.log('=== evoX CoreOS - Construction de la base de données unifiée ===');
  console.log(`Mode : ${SCRAPE_MODE}`);
  if (SCRAPE_MODE === 'screenscraper' || SCRAPE_MODE === 'libretro' || SCRAPE_MODE === 'steamgriddb') {
    console.log(`\nRécupération du catalogue : NoPayStation...`);
    const npsGames = await buildNpsGames();
    if (npsGames.length === 0) {
      console.log('  ⚠️ Aucun contenu récupéré pour NoPayStation.');
      return;
    }
    console.log(`  → ${npsGames.length} entrées NoPayStation normalisées.`);
    if (SCRAPE_MODE === 'screenscraper') {
      await enrichNpsWithScreenScraper(npsGames);
    } else if (SCRAPE_MODE === 'libretro') {
      await enrichNpsWithLibretro(npsGames);
    } else {
      // SteamGridDB ne complète que les jeux encore sans jaquette : on applique d'abord
      // les caches ScreenScraper et Libretro disponibles dans le job.
      await enrichNpsWithScreenScraper(npsGames, { offline: true });
      await enrichNpsWithLibretro(npsGames, { offline: true });
      await enrichNpsWithSteamGridDB(npsGames);
    }
    console.log(`\n✓ Cache ${SCRAPE_MODE} enregistré (mode job ${SCRAPE_MODE}).`);
    return;
  }
  if (RAWG_API_KEY) {
    console.log('✓ Token RAWG.io détecté, enrichissement automatique activé (Jeux uniquement).');
  } else {
    console.log('ℹ Aucun token RAWG.io spécifié (RAWG_API_KEY). Normalisation directe.');
  }

  const allGames = [];

  for (const src of SOURCES) {
    console.log(`\nRécupération du catalogue : ${src.name}...`);
    let loaded = null;
    for (const rawUrl of src.urls) {
      let u = rawUrl;
      if (u.includes('github.com/') && u.includes('/blob/')) {
        u = u.replace('github.com/', 'raw.githubusercontent.com/').replace('/blob/', '/');
      }
      try {
        const res = await fetch(u, { headers: { 'User-Agent': 'evoX-Hub-Store-Build/1.0' } });
        if (res.ok) {
          loaded = await res.json();
          console.log(`  ✓ Données téléchargées depuis : ${u}`);
          break;
        }
      } catch (err) {
        console.warn(`  ! Impossible de contacter ${u}: ${err.message}`);
      }
    }

    if (loaded) {
      const items = Array.isArray(loaded)
        ? loaded
        : (loaded.releases || loaded.apps || loaded.packages || loaded.items || []);
      console.log(`  → ${items.length} éléments bruts trouvés.`);
      const normalized = items.map((x, idx) => normalizeItem(x, idx, src.id, src.name));
      allGames.push(...normalized);
    } else {
      console.log(`  ⚠️ Aucun contenu récupéré pour ${src.name}.`);
    }
  }

  if (SCRAPE_MODE !== 'rawg') {
    console.log(`\nRécupération du catalogue : PS3 Store...`);
    const ps3Games = buildPs3Games();
    if (ps3Games.length > 0) {
      console.log(`  → ${ps3Games.length} titres PS3 normalisés.`);
      allGames.push(...ps3Games);
    } else {
      console.log(`  ⚠️ Aucun contenu récupéré pour PS3 Store.`);
    }

    console.log(`\nRécupération du catalogue : NoPayStation...`);
    const npsGames = await buildNpsGames();
    if (npsGames.length > 0) {
      console.log(`  → ${npsGames.length} entrées NoPayStation normalisées.`);
      if (IS_BUILD_ONLY) {
        await enrichNpsWithScreenScraper(npsGames, { offline: true });
        await enrichNpsWithLibretro(npsGames, { offline: true });
        await enrichNpsWithSteamGridDB(npsGames, { offline: true });
      } else {
        await enrichNpsWithScreenScraper(npsGames);
        await enrichNpsWithLibretro(npsGames);
        await enrichNpsWithSteamGridDB(npsGames);
      }
      allGames.push(...npsGames);
    } else {
      console.log(`  ⚠️ Aucun contenu récupéré pour NoPayStation.`);
    }
  }

  console.log(`\nTotal titres normalisés : ${allGames.length}`);

  // Charger le cache existant pour ne PAS rescrapper ce qui est déjà enrichi
  const existingDbPath = path.resolve(__dirname, '../public/catalog_database.json');
  const diskCachePath = path.resolve(__dirname, '../.rawg_cache.json');
  const memoryCache = new Map();

  function populateCacheFromList(list) {
    if (!Array.isArray(list)) return;
    for (const item of list) {
      if (item && item.enrichedAt) {
        if (item.titleId && item.titleId !== 'N/A') {
          memoryCache.set('ID:' + item.titleId.toUpperCase(), item);
        }
        if (item.normalizedTitle) {
          memoryCache.set('TITLE:' + item.normalizedTitle.toLowerCase().trim(), item);
        }
        if (item.title) {
          memoryCache.set('TITLE:' + item.title.toLowerCase().trim(), item);
        }
      }
    }
  }

  if (fs.existsSync(existingDbPath)) {
    try {
      const existingDb = JSON.parse(fs.readFileSync(existingDbPath, 'utf-8'));
      populateCacheFromList(existingDb);
    } catch {}
  }
  if (fs.existsSync(diskCachePath)) {
    try {
      const diskCache = JSON.parse(fs.readFileSync(diskCachePath, 'utf-8'));
      populateCacheFromList(diskCache);
    } catch {}
  }

  if (memoryCache.size > 0) {
    console.log(`⚡ Cache détecté : ${memoryCache.size} fiches déjà enrichies prêtes à être réutilisées instantanément.`);
  }

  if (RAWG_API_KEY && allGames.length > 0) {
    const gameItems = allGames.filter(g => g.catalogSource !== 'homebrew' && g.catalogSource !== 'evox' && g.catalogSource !== 'ps3' && !g.catalogSource.startsWith('nps') && g.category !== 'Homebrew');
    console.log(`\nTraitement des ${gameItems.length} jeux (Homebrew exclus)...`);
    
    let reusedCount = 0;
    let newlyEnrichedCount = 0;
    let rawgCapReached = false;

    for (let i = 0; i < allGames.length; i++) {
      const g = allGames[i];
      if (g.catalogSource === 'homebrew' || g.catalogSource === 'evox' || g.catalogSource === 'ps3' || g.catalogSource.startsWith('nps') || g.category === 'Homebrew') {
        continue;
      }

      // 1. Vérifier si le jeu a déjà été enrichi dans le cache
      const cached = (g.titleId && g.titleId !== 'N/A' && memoryCache.get('ID:' + g.titleId.toUpperCase()))
        || memoryCache.get('TITLE:' + (g.normalizedTitle || g.title).toLowerCase().trim());

      if (cached && cached.enrichedAt) {
        // Réutilisation instantanée sans appel réseau ! (0 ms)
        allGames[i] = {
          ...g,
          rawgId: cached.rawgId,
          rawgSlug: cached.rawgSlug,
          releaseDate: cached.releaseDate || g.releaseDate,
          rating: cached.rating,
          metacritic: cached.metacritic,
          metacriticUrl: cached.metacriticUrl,
          banner: cached.banner || g.banner,
          icon: g.icon && !g.icon.includes('placeholder') && !g.icon.includes('unsplash')
            ? g.icon
            : (cached.banner || cached.icon || g.icon),
          genres: cached.genres && cached.genres.length > 0 ? cached.genres : g.genres,
          developers: cached.developers,
          publishers: cached.publishers,
          esrb: cached.esrb,
          playtime: cached.playtime,
          website: cached.website,
          redditUrl: cached.redditUrl,
          tags: cached.tags,
          screenshots: cached.screenshots,
          description: cached.description || g.description,
          enrichedAt: cached.enrichedAt
        };
        reusedCount++;
        continue;
      }

      // 2. Si le jeu est nouveau : appel à RAWG.io (uniquement dans le job RAWG ou en local)
      if (!CAN_FETCH_RAWG) continue;
      if (newlyEnrichedCount >= RAWG_MAX_PER_RUN) {
        rawgCapReached = true;
        break;
      }
      newlyEnrichedCount++;
      const gameShortTitle = (g.title || 'Inconnu').slice(0, 35);
      console.log(`  [+${newlyEnrichedCount}] RAWG Scraping (${i + 1}/${allGames.length}) : "${gameShortTitle}"...`);
      
      const enriched = await enrichWithRawg(g, RAWG_API_KEY);
      if (enriched) {
        allGames[i] = {
          ...g,
          ...enriched,
          genres: enriched.genres && enriched.genres.length > 0 ? enriched.genres : g.genres,
          description: enriched.description || g.description
        };
      } else {
        // Marquer comme traité pour éviter de réinterroger RAWG à chaque run
        allGames[i].enrichedAt = new Date().toISOString();
      }

      // Ajouter au cache mémoire
      if (g.titleId && g.titleId !== 'N/A') memoryCache.set('ID:' + g.titleId.toUpperCase(), allGames[i]);
      memoryCache.set('TITLE:' + (g.normalizedTitle || g.title).toLowerCase().trim(), allGames[i]);

      // Sauvegarde progressive du cache sur disque tous les 20 nouveaux jeux (sécurité)
      if (newlyEnrichedCount % 20 === 0) {
        try {
          const cacheData = Array.from(memoryCache.values());
          fs.writeFileSync(diskCachePath, JSON.stringify(cacheData, null, 2), 'utf-8');
        } catch {}
      }

      // Pause de 220ms pour respecter la limite de taux de RAWG.io
      await new Promise(r => setTimeout(r, 220));
    }
    console.log(`\n✓ Résumé : ${reusedCount} jeux réutilisés du cache (instantané 0ms), ${newlyEnrichedCount} nouveaux jeux enrichis.`);
    if (rawgCapReached) {
      console.log(`  ℹ RAWG : plafond de ${RAWG_MAX_PER_RUN} nouveaux jeux atteint pour ce run, la suite au prochain run.`);
    }
  }

  // Sauvegarde finale du cache disque persistant
  try {
    const cacheData = Array.from(memoryCache.values());
    fs.writeFileSync(diskCachePath, JSON.stringify(cacheData, null, 2), 'utf-8');
  } catch {}

  if (SCRAPE_MODE === 'rawg') {
    console.log(`\n✓ Cache RAWG enregistré (mode job RAWG).`);
    return;
  }

  // Écriture du fichier final
  const outputDir = path.resolve(__dirname, '../public');
  if (!fs.existsSync(outputDir)) {
    fs.mkdirSync(outputDir, { recursive: true });
  }

  // NoPayStation est séparé de la base principale : un fichier par plateforme
  // ET par type (jeux / DLC / mises à jour), chargé par le site seulement quand
  // l'utilisateur choisit cette sous-catégorie.
  const npsOutputDir = path.join(outputDir, 'catalogs');
  if (!fs.existsSync(npsOutputDir)) fs.mkdirSync(npsOutputDir, { recursive: true });
  // Nettoyer les anciens fichiers NoPayStation (ancien découpage par plateforme)
  const expectedNpsFiles = new Set(['nps_index.json', ...NPS_SUBCATALOGS.map(c => `${c.id}.json`)]);
  try {
    for (const f of fs.readdirSync(npsOutputDir)) {
      if (f.startsWith('nps-') && f.endsWith('.json') && !expectedNpsFiles.has(f)) {
        fs.unlinkSync(path.join(npsOutputDir, f));
      }
    }
  } catch {}

  const npsCounts = {};
  for (const cat of NPS_SUBCATALOGS) {
    const sourceId = cat.id;
    const list = allGames.filter(g => g.catalogSource === sourceId);
    npsCounts[sourceId] = list.length;
    fs.writeFileSync(path.join(npsOutputDir, `${sourceId}.json`), JSON.stringify(list), 'utf-8');
  }
  fs.writeFileSync(path.join(npsOutputDir, 'nps_index.json'), JSON.stringify(npsCounts), 'utf-8');

  const mainGames = allGames.filter(g => !g.catalogSource.startsWith('nps-'));
  const outputPath = path.join(outputDir, 'catalog_database.json');
  fs.writeFileSync(outputPath, JSON.stringify(mainGames), 'utf-8');

  console.log(`\n✓ Base de données finale générée avec succès :`);
  console.log(`  Fichier : ${outputPath}`);
  console.log(`  Titres (base principale) : ${mainGames.length}`);
  console.log(`  NoPayStation (fichiers séparés) : ${JSON.stringify(npsCounts)}`);
  console.log(`  Mises à jour & DLCs détectés : ${allGames.filter(g => g.hasUpdates).length}`);
  console.log('=========================================================\n');
}

main().catch(err => {
  console.error('Erreur critique pendant la génération du catalogue:', err);
  process.exit(1);
});
