#!/usr/bin/env node
// Build the PS3 Store catalogue (data/catalog.jsonl) from the PS3-Pro / PSN-Content
// NoPayStation-style database.
//
//   sources (cached in data/src/, fetched when missing or with --refresh):
//     resources/database/content/official/games.tsv          (Title ID, Region, Name, PKG, RAP, Content ID, Date, ., Size, .)
//     resources/database/content/official/dlcs.tsv           (DLC add-ons, attached to their base Title ID)
//     resources/database/covers/index.tsv                    (title ids that have a cover JPG)
//     PS3-Pro/License-Files .github/catalog.json             (license status + file name per content id)
//     PS3-Pro/License-Files git tree                         (file sizes: a 0-byte .rap is not a real license)
//     resources/database/helpers/igdb-details.json           (IGDB cover art + genres per Title ID)
//     resources/database/screenscraper/59.json               (ScreenScraper PS3 genre taxonomy, keyed by name)
//
//   rules:
//     - PS3 games only: drops PS1 classics "(PSX)" and PS2 classics "(PS2)"
//     - drops demos / betas / trials (a "Trial to Full" title is kept - it is the game)
//     - drops entries whose package URL is not http(s)
//     - drops entries outside the US / EU regions (JP / ASIA / INT releases are not kept)
//     - de-duplicates identical Content IDs (the same package listed twice)
//     - keeps only games whose RAP licence is usable:
//         rk "hex"  -> the 16-byte RAP key is in the TSV's RAP column (hex)
//         rk "repo" -> a 16-byte .rap exists in PS3-Pro/License-Files/files/<ContentID>.rap
//         rk "none" -> the game needs no licence (NOT REQUIRED)
//       (a missing/empty licence means the game would not start in the emulator,
//        so it is left out of the catalogue instead of shipping a dead tile)
//     - cover art: cv=1 marks a cover JPG in PS3-Pro/PSN-Content covers/uncompressed;
//       variants without one (or with one) also carry cu = an images.igdb.com cover
//       from PSN-Content's helpers/igdb-details.json as a fallback the service can use
//     - regional versions of the same game are grouped under ONE title: the group
//       key normalises case, trademark signs, punctuation, roman numerals, language
//       tags ("(German)", "- DE", ...) and edition suffixes ("Deluxe Edition",
//       "Director's Cut", ...) so "Call of Duty: Black Ops II", "... Black Ops 2",
//       "... (England/France)" and "... Black Ops II (German)" collapse onto one card
//       with every regional package as a variant (aliases for odd spellings in ALIAS)
//     - genres ("g", bitmask, order matches GENRE_NAMES in native/service/ps3d.c):
//         ScreenScraper's PS3 genre taxonomy is the primary source (it is curated per
//         game and does not tag every shooter as "Simulator"); IGDB genres are the
//         fallback for titles ScreenScraper does not have, with its over-tagging dropped
//         (Simulator/Strategy/Arcade are only kept when they are the game's own genre);
//         TITLE_RULES + FORCE fill in the remaining franchises/one-offs by name
//
// Output line (compact JSON, one line per TITLE, regional versions inside):
//   {"id":165,"t":"1942: Joint Strike","v":[
//     {"id":165,"tid":"NPUB30024","cid":"...","r":"US","sz":987927856,"d":"2018-02-17",
//      "ts":1518825585,"u":"http://...pkg","rk":"hex|repo|none","rh":"<32 hex>","cv":1,
//      "cu":"https://images.igdb.com/igdb/image/upload/t_cover_big_2x/co1234.jpg"},
//     {"id":1475,"tid":"NPEB00026","cid":"...","r":"EU",...}]}
//   The title id is its first variant's id; each variant keeps its own uid/id.
//
// Public catalogue URL (for the console cover + license fetches):
//   covers   https://raw.githubusercontent.com/PS3-Pro/PSN-Content/master/resources/database/covers/uncompressed/<TID>.JPG
//   licenses https://raw.githubusercontent.com/PS3-Pro/License-Files/main/files/<CID>.rap
//
// Usage:  node catalog/build_catalog.mjs [--refresh]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'data', 'src');
const OUT = path.join(ROOT, 'data', 'catalog.jsonl');
const REFRESH = process.argv.includes('--refresh');

const URLS = {
  games: 'https://raw.githubusercontent.com/PS3-Pro/PSN-Content/main/resources/database/content/official/games.tsv',
  dlcs: 'https://raw.githubusercontent.com/PS3-Pro/PSN-Content/main/resources/database/content/official/dlcs.tsv',
  covers: 'https://raw.githubusercontent.com/PS3-Pro/PSN-Content/main/resources/database/covers/index.tsv',
  licCatalog: 'https://raw.githubusercontent.com/PS3-Pro/License-Files/main/.github/catalog.json',
  licTree: 'https://api.github.com/repos/PS3-Pro/License-Files/git/trees/main?recursive=1',
  igdb: 'https://raw.githubusercontent.com/PS3-Pro/PSN-Content/main/resources/database/helpers/igdb-details.json',
  screenscraper: 'https://raw.githubusercontent.com/PS3-Pro/PSN-Content/main/resources/database/screenscraper/59.json',
};
const FILES = {
  games: path.join(SRC, 'games.tsv'),
  dlcs: path.join(SRC, 'dlcs.tsv'),
  covers: path.join(SRC, 'covers-index.tsv'),
  licCatalog: path.join(SRC, 'license-catalog.json'),
  licTree: path.join(SRC, 'license-tree.json'),
  igdb: path.join(SRC, 'igdb-details.json'),
  screenscraper: path.join(SRC, 'screenscraper-59.json'),
};

fs.mkdirSync(SRC, { recursive: true });

async function fetchTo(url, dest) {
  const res = await fetch(url, { headers: { 'User-Agent': 'ps3-store-catalog-builder', ...(process.env.GITHUB_TOKEN ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {}) } });
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(dest, buf);
  return buf.length;
}

for (const key of Object.keys(URLS)) {
  if (!REFRESH && fs.existsSync(FILES[key]) && fs.statSync(FILES[key]).size > 1000) continue;
  const n = await fetchTo(URLS[key], FILES[key]);
  console.log(`fetched ${key}: ${n} bytes`);
}

// ---- isDemoLikeTitle: mirrors the detection the PSN-Content site uses --------
function isDemoLikeTitle(value) {
  const raw = String(value || '');
  let text = raw;
  try { text = raw.normalize('NFKC'); } catch {}
  text = text.trim();
  if (!/(?:d[ée]mo|デモ|体験版|體驗版|试玩版|試玩版|試遊|체험판|демо|пробная|beta|ベータ|trial|test|versi[oó]n|wersja)/i.test(text)) return false;
  if (/\btrial\s+to\s+full\b/i.test(text)) return false;
  if (/\bdoko\s+demo\s+issh(?:o|yo)\b/i.test(text)) return false;
  if (/\b(?:demo|d[ée]mo)\b|デモ|体験版|體驗版|试玩版|試玩版|試遊|체험판|демо(?:нстрационная)?(?:\s*[-–—]?\s*версия)?|пробная\s+версия/i.test(text)) return true;
  if (/\bbeta\b|ベータ|\bBETA\s*版/i.test(text)) return true;
  if (/\btrial\s+(?:version|ver(?:sion)?\.?|edition)\b/i.test(text)) return true;
  if (/\btestversie\b|\bversi[oó]n\s+de\s+prueba\b|\bwersja\s+(?:demonstracyjna|pr[oó]bna)\b/i.test(text)) return true;
  if (/demo\d+\s*$/i.test(text)) return true;
  if (/\b(?:online\s+)?trial(?:\s+(?:version|ver(?:sion)?\.?|edition)?\s*)\)/i.test(text)) return true;
  if (/(?:^|\s|\()trial(?:\s+(?:version|ver(?:sion)?\.?|edition))?\s*$/i.test(text)) return true;
  if (/\(\s*trial(?:\s+(?:version|ver(?:sion)?\.?|edition)?\s*)\)/i.test(text)) return true;
  if (/\bnetwork\s+test(?:\s+ver(?:sion)?\.?)?\s*$/i.test(text)) return true;
  return false;
}

// ---- platform / content-type filters ------------------------------------------
// Only native PS3 games. Drops the PSN formats that come mixed into games.tsv
// but are not PS3 titles the emulator can run: PS1 classics, PS2 classics,
// PSP minis, PC Engine / TurboGrafx, PS3/PSP combo titles, PS3 apps/manuals/
// soundtracks, and non-game extras.
// PS3 title IDs: NPUA/NPEA/NPJA + NPUB/NPEB/NPJB (PSN games/full games),
// NPHA/NPHB/NPHC (Asia) and the disc-style BCx/BLx/ULx ids. Everything else in
// games.tsv (NPJJ/NPJC/NPJD/NPEF/NPUJ/NPUC/NPUF/NPUP/NPUO/NPJN/NPIA/NPHD/NPUZ/
// NPED/NPUD) is PS1/PS2/PSP/PC Engine content or a PS3 app/manual.
const PS3_TITLE_PREFIX_OK = /^(?:NP[UEJ][AB]|NPH[ABC]|BC[EJU]|BL[EJU]|UL[EJU])/;
function dropNonPs3(tid, name, size) {
  if (!PS3_TITLE_PREFIX_OK.test(tid)) return 'platform';
  if (/\(PSX\)|\(PS1 Classic\)|\(PS2 Class|\(PS2\)|\(PS3\/PSP\)|\(PC Engine\)|\(TurboGrafx|\(Minis?\)|\(PSP/i.test(name)) return 'platform';
  if (/soundtrack|digital manual|digimanual|\bmanual\b|\bdynamic theme\b|\btheme\b|\bavatar\b|wallpaper/i.test(name)) return 'extra';
  if (/^adhocparty|netflix|hulu|crunchyroll|youtube|video unlimited|playmemories|gamecenter|redbox|digital network|^nba$|^nba |^nhl\b|music unlimited/i.test(name)) return 'app';
  if (size > 0 && size < 1024 * 1024) return 'tiny';
  return '';
}

// ---- load sources -------------------------------------------------------------
const gamesRaw = fs.readFileSync(FILES.games, 'utf8').replace(/^\uFEFF/, '');
const lines = gamesRaw.split(/\r?\n/).filter((l) => l.trim());
const head = lines.shift().split('\t');
const col = (name) => head.indexOf(name);
const C = {
  tid: col('Title ID'), region: col('Region'), name: col('Name'), pkg: col('PKG direct link'),
  rap: col('RAP'), cid: col('Content ID'), date: col('Last Modification Date'), size: col('File Size'),
};

const lic = JSON.parse(fs.readFileSync(FILES.licCatalog, 'utf8'));
const licByCid = new Map();
for (const e of (lic.content || [])) if (e.cid) licByCid.set(String(e.cid).trim().toUpperCase(), e);

const tree = JSON.parse(fs.readFileSync(FILES.licTree, 'utf8'));
const rapSize = new Map(); // "<ContentID>.rap" (upper) -> bytes
for (const t of (tree.tree || [])) {
  if (t.type !== 'blob' || !t.path.startsWith('files/')) continue;
  const n = t.path.slice(6);
  if (!/\.rap$/i.test(n)) continue;
  rapSize.set(n.toUpperCase(), t.size);
}

const covers = new Set(fs.readFileSync(FILES.covers, 'utf8').split(/\r?\n/).map((s) => s.trim()).filter(Boolean));

// IGDB cover art + genres (PSN-Content helpers/igdb-details.json): Title ID ->
// [igdb id, platform, { cover: "https://images.igdb.com/...", genres: [...] }, hash].
// The PSN-Content covers folder has no JPG for a good chunk of the PSN releases;
// their IGDB cover is the fallback the service downloads when the PSN cover is
// missing (or 404s). IGDB genres are only a fallback for the category mask (see
// the genre section below) - IGDB tags nearly every shooter/fighter as
// "Simulator", "Strategy" and "Arcade", which is what used to shove Battlefield
// and Call of Duty into Simulator.
const igdbGames = JSON.parse(fs.readFileSync(FILES.igdb, 'utf8')).games || {};
function igdbCover(tid) {
  const e = igdbGames[tid];
  const c = e && e[2] && e[2].cover;
  return typeof c === 'string' && /^https:\/\/images\.igdb\.com\//.test(c) ? c : '';
}

// ---- title canonicalisation (one card per game) --------------------------------
// The same game is listed in games.tsv under several names: per region, per language
// ("(German)", "(England/France)", "- DE"), per edition ("- Deluxe Edition",
// "Director's Cut"), with "™"/"®" glued on, with roman numerals or arabic digits
// ("Mafia II" / "Mafia 2"), with or without punctuation ("L.A. Noire" / "LA Noire").
// canonicalKey() folds all of that to one key so those rows land in one group.
const ROMAN = { ii: '2', iii: '3', iv: '4', vi: '6', vii: '7', viii: '8', ix: '9', xi: '11', xii: '12', xiii: '13' };
const LOCALE_WORD = /^(?:anz|de|fra|ita|spa|ger|tur|eu|us|uk|en|fr|it|es|pt|nl|ru|pl|se|no|dk|fi|cs|el|he|ar|russian|french|german|english|dutch|polish|portuguese|italian|spanish|japanese|korean|england|italy|spain|france|germany|russia|poland|portugal|brazil|japan|korea|netherland|netherlands|turkey|australia|europe|america)$/i;
const EDITION_SUFFIX = /(?:\s*[-–—]\s*|\s*:\s*|\s+)(?:the\s+)?(?:deluxe(?:\s+edition)?|ultimate(?:\s+edition)?|complete\s+(?:edition|collection|tale)|gold\s+edition|special\s+edition|collector'?s?\s+edition|premium\s+edition|game\s+of\s+the\s+year(?:\s+edition)?|goty(?:\s+edition)?|digital\s+(?:edition|version|download)|hd\s+edition|remastered(?:\s+edition)?|director'?s?\s+cut|directors\s+cut|ultimate\s+box|full\s+game|early\s+access|the\s+complete\s+tale|templar\s+edition|legion\s+edition|playstation\s?3\s+edition|hd)$/i;
const TRAILING_LOCALE = /\s*[-–—]\s*(?:DE|EU|US|UK|FR|GER|FRA|ITA|SPA|ANZ|TUR)(?:\s*(?:[-–—,]\s*(?:DE|EU|US|UK|FR|GER|FRA|ITA|SPA|ANZ|TUR))*)?$/i;
const MULTIWORD_NUMERAL = /\b(?:back to the future|sam and max|sam & max|tales of monkey island|jurassic park(?: the game)?|strongbad'?s cool game for attractive people|minecraft:? story mode|the walking dead:? michonne|tales from the borderlands|siren(?: - blood curse)?|firstplay|qore)\b/i;

function stripParens(s) {
  return s.replace(/\(([^()]*)\)/g, (m, inner) => {
    const t = inner.trim();
    const tl = t.toLowerCase();
    if (tl === 'trial' || tl === 'trial to full') return ' ';
    if (/^(?:install both parts separately|downloader.*|digital download|version [\d.]+|app version [\d.]+)$/i.test(tl)) return ' ';
    const parts = t.split(/[\s,\/-]+/i).filter(Boolean).map((x) => x.toLowerCase());
    if (parts.length && parts.every((p) => LOCALE_WORD.test(p))) return ' ';
    return m;
  });
}
function stripEdition(s) {
  let x = s;
  let prev;
  do { prev = x; x = x.replace(EDITION_SUFFIX, '').trim(); } while (x !== prev);
  x = x.replace(TRAILING_LOCALE, '').trim();
  x = x.replace(/\s+(?:ps3|playstation\s?3)(?:\s+edition)?\s*$/i, '').trim();
  return x;
}
// manual aliases: canonicalKey -> canonicalKey of the real entry (spellings/typos
// and the handful of cases the generic rules cannot line up)
const ALIAS = {
  // spelling / typo pairs (key on the left folds into the key on the right)
  cloudbberrykingdom: 'cloudberrykingdom',
  residenteviloperationracooncity: 'residenteviloperationraccooncity',
  legopiratesofthecarribbean: 'legopiratesofthecaribbean',
  bloodknight: 'bloodknights',
  slampboltscrappers: 'slamboltscrappers',
  slycooperandthethieviusraccoounus: 'slycooperandthethieviusraccoonus',
  vandalheartsflamesofjudgement: 'vandalheartsflamesofjudgment',
  rushnattackexpatriots: 'rushnattackexpatriot',
  magicthegatheringduelsoftheplanewalkers: 'magicthegatheringduelsoftheplaneswalkers',
  castlevanialordsoftheshadows2: 'castlevanialordsofshadows2',
  dragonballzbattleofz: 'dragonballbattleofz',
  bittrippresentsrunner2futurelegendofrythmalien: 'bittrippresentsrunner2futurelegendofrhythmalien',
  // same game under a different listing name
  saintsrow3: 'saintsrowthethird',
  jakanddaxter2renegade: 'jak2',
  jakanddaxter3: 'jak3',
  ratchetandclank2: 'ratchetandclank2goingcommando',
  ratchetandclank3: 'ratchetandclank3upyourarsenal',
  ratchetgladiatorratchetdeadlocked: 'ratchetdeadlocked',
  ghostreconadvancedwarfighters2: 'tomclancysghostreconadvancedwarfighter2',
  tcsghostreconfuturesoldier: 'tomclancyghostreconfuturesoldier',
  metalgearsolidrisingrevengeance: 'metalgearrisingrevengeance',
  ninjagaiden2sigma: 'ninjagaidensigma2',
  mgs4database: 'metalgearsolid4database',
  legobatman2dcheroes: 'legobatman2dcsuperheroes',
  disneyepicmickey2thepoweroftwo: 'epicmickey2thepoweroftwo',
  tekken5dronlineupgrade: 'tekken5darkresurrection',
  retrocityrampagedx: 'retrocityrampage',
  undernightinbirthexelatest: 'undernightinbirthexelate',
  callofdutyclassicfrenchversion: 'callofdutyclassic',
  pes2014proevolutionsoccer: 'proevolutionsoccer2014',
  warhammer40kspacemarine: 'warhammer40000spacemarine',
  sirenbloodcursekapiteleinsrufdersirenespielgegenstand1: 'sirenbloodcurseep1',
  princeofpersiaforgottensands: 'princeofpersiatheforgottensands',
  princeofpersiasandsoftime: 'princeofpersiathesandsoftime',
  princeofpersiatwothrones: 'princeofpersiathetwothrones',
  ridgeracer73dlicensever: 'ridgeracer73d',
  castleofillusionstarringmickeymouseoriginal: 'castleofillusionstarringmickeymouse',
  ragnarokodysseyaceeu: 'ragnarokodysseyace',
  anotherworld20thanniversaryedition: 'anotherworld',
  midnightclublosangeles: 'midnightclubla',
  superstreetfighter2hdremix: 'superstreetfighter2turbohdremix',
  ratchetandclankfuturequestforbooty: 'ratchetandclankquestforbooty',
  ratchetandclankintothenexus: 'ratchetandclanknexus',
  disneypixarcars2thevideogame: 'cars2',
  tekken5darkresurrectiononline: 'tekken5darkresurrection',
};

function canonicalKey(name) {
  let s = String(name || '');
  s = s.toLowerCase();
  s = s.replace(/[\u2122\u00ae\u00a9]/g, ' ').replace(/['\u2019\u2018`]/g, '').replace(/&/g, ' and ');
  try { s = s.normalize('NFKD').replace(/\p{M}+/gu, ''); } catch {}
  s = s.replace(/[\u2122\u00ae\u00a9]/g, ' ');
  // series episodes: "Back to the Future - Episode 1: It's About Time" and
  // "Back to the Future Episode 1" are the same episode - key on series + number
  const ep = s.match(/^(.*?)(?:\s*[-–—:(]\s*|\s+)(?:episode|chapter|ep\.?|part)\s*(\d+)[.,:]?/i);
  if (ep && ep[1].trim().length >= 4) {
    const series = ep[1].replace(/[:]/g, ' ').replace(/\s+/g, ' ').trim().replace(/\s*-?\s*(?:the game|full series)\s*$/i, '');
    s = `${series} ep${parseInt(ep[2], 10)}`;
  }
  s = stripParens(s);
  s = stripEdition(s);
  s = s.replace(/^(.+),\s*(the|a|an)\s*$/i, (m, a, b) => `${b} ${a}`);
  // british -> american spellings
  s = s.replace(/\bhonour\b/g, 'honor').replace(/\bcolour\b/g, 'color').replace(/\barmour\b/g, 'armor');
  let toks = s.split(/[^\p{L}\p{N}]+/gu).filter(Boolean);
  if (toks.length > 1 && (toks[0] === 'the' || toks[0] === 'a' || toks[0] === 'an')) toks = toks.slice(1);
  toks = toks.map((t) => ROMAN[t] || t);
  if (toks.length && toks[toks.length - 1] === 'v') toks[toks.length - 1] = '5';
  let k = toks.join('');
  if (Object.prototype.hasOwnProperty.call(ALIAS, k) && ALIAS[k] !== k) k = ALIAS[k];
  return k;
}
function display_title(name) {
  return String(name || '').replace(/\s*\(\s*trial to full\s*\)\s*$/i, '').trim();
}

// ---- store genre categories ------------------------------------------------------
// Order of GENRE_DEFS == GENRE_NAMES in native/service/ps3d.c (bit 0 = Action ...).
const GENRE_DEFS = [
  'Action', 'Adventure', 'Shooter', 'RPG', 'Strategy', 'Puzzle', 'Platform',
  'Racing', 'Sports', 'Simulator', 'Arcade', 'Music', 'Casual',
];
const GBIT = new Map(GENRE_DEFS.map((n, i) => [n, 1 << i]));

// ScreenScraper genre taxonomy (French labels) -> store categories. This is the
// primary source: it is curated per game and cleanly separates Shooters ("Tir"),
// Racing ("Course, Conduite"), fighting ("Combat"), simulation ("Simulation"), ...
const SS_RULES = [
  [/^tir\b|^tir\s*\/|^tir avec|^shoot'?em\s?up/, ['Shooter']],
  [/^plateforme \/ shooter/, ['Platform', 'Shooter']],
  [/^plateforme \/ fighter/, ['Platform', 'Action']],
  [/^plateforme/, ['Platform']],
  [/^action \/ aventure/, ['Action', 'Adventure']],
  [/^action rpg/, ['Action', 'RPG']],
  [/^action\b/, ['Action']],
  [/^combat\b/, ['Action']],
  [/^beat'?em all/, ['Action']],
  [/^aventure/, ['Adventure']],
  [/^course\b/, ['Racing']],
  [/^sport\b/, ['Sports']],
  [/^chasse|^peche/, ['Sports']],
  [/^jeu de r[oô]le japonais/, ['RPG']],
  [/^jeu de r[oô]le tactique/, ['RPG', 'Strategy']],
  [/^jeu de r[oô]les|^mmorpg|^dungeon rpg/, ['RPG']],
  [/^puzzle-game|^r[eé]flexion/, ['Puzzle']],
  [/^strat[eé]gie|^construction & management/, ['Strategy']],
  [/^simulation/, ['Simulator']],
  [/^musique|^danse|^chant|^rythme/, ['Music']],
  [/^casual game|^quiz|^jeu de cartes|^jeu de societe|^mahjong|^casino|^flipper|^ludo-educatif/, ['Casual']],
  [/^compilation/, []],
  [/^divers/, []],
];
function ssCategories(str) {
  const out = new Set();
  for (const part of String(str || '').split(';')) {
    const t = part.trim().toLowerCase();
    if (!t) continue;
    for (const [re, cats] of SS_RULES) {
      if (re.test(t)) { for (const c of cats) out.add(c); break; }
    }
  }
  return out;
}
const ssGames = JSON.parse(fs.readFileSync(FILES.screenscraper, 'utf8')).games || [];
const ssByKey = new Map(); // canonicalKey(name) -> Set(categories)
for (const g of ssGames) {
  const nm = g && g[1];
  if (!nm) continue;
  const cats = ssCategories(g[5]);
  if (!cats.size) continue;
  const k = canonicalKey(nm);
  let set = ssByKey.get(k);
  if (!set) { set = new Set(); ssByKey.set(k, set); }
  for (const c of cats) set.add(c);
}

// IGDB genre names -> store categories (fallback source)
const IGDB_MAP = new Map([
  ["Hack and slash/Beat 'em up", 'Action'], ['Fighting', 'Action'], ['MOBA', 'Action'],
  ['Adventure', 'Adventure'], ['Point-and-click', 'Adventure'], ['Visual Novel', 'Adventure'],
  ['Shooter', 'Shooter'],
  ['Role-playing (RPG)', 'RPG'],
  ['Strategy', 'Strategy'], ['Tactical', 'Strategy'], ['Turn-based strategy (TBS)', 'Strategy'], ['Real Time Strategy (RTS)', 'Strategy'],
  ['Puzzle', 'Puzzle'], ['Platform', 'Platform'], ['Racing', 'Racing'], ['Sport', 'Sports'],
  ['Simulator', 'Simulator'], ['Arcade', 'Arcade'], ['Music', 'Music'],
  ['Card & Board Game', 'Casual'], ['Quiz/Trivia', 'Casual'], ['Pinball', 'Casual'],
]);
// IGDB over-tags: nearly every shooter gets Simulator/Strategy/Arcade, every
// racer gets Simulator/Sport, every action game gets Adventure. Fold those back
// so the category matches the game's own genre.
function igdbCategories(names) {
  const has = (n) => names.includes(n);
  const S = new Set();
  for (const n of names) { const c = IGDB_MAP.get(n); if (c) S.add(c); }
  if (!S.size) return S;
  const explicitStrategy = has('Real Time Strategy (RTS)') || has('Turn-based strategy (TBS)');
  const fighty = has('Fighting') || has("Hack and slash/Beat 'em up");
  const pointClick = has('Point-and-click') || has('Visual Novel');
  if (explicitStrategy) { S.delete('Shooter'); S.delete('Simulator'); }
  else if (S.size > 1) S.delete('Strategy');
  if (S.size > 1) { S.delete('Simulator'); S.delete('Arcade'); }
  if (S.has('Racing') && S.has('Sports')) {
    if (S.has('Platform')) S.delete('Racing'); else S.delete('Sports');
  }
  if (S.has('Shooter') && S.has('Adventure') && (has('Tactical') || has('Strategy') || has('Simulator') || has('Racing'))) S.delete('Adventure');
  if (S.has('Puzzle') && (S.has('Shooter') || S.has('RPG') || fighty) && !pointClick) S.delete('Puzzle');
  return postClean(S, explicitStrategy);
}

// Cross-source clean-up: what a game is NOT, when it already is something else.
// Simulator is kept only for actual simulations (on its own, or with Strategy /
// Casual for management/casual sims) - never for a shooter, racer or sports game.
function postClean(cats, explicitStrategy) {
  const S = new Set(cats);
  if (S.size > 1 && !explicitStrategy) S.delete('Strategy');
  if (S.has('Simulator')) {
    const others = [...S].filter((c) => c !== 'Simulator' && c !== 'Strategy' && c !== 'Casual');
    if (others.length) S.delete('Simulator');
  }
  if (S.has('Shooter')) { S.delete('Sports'); S.delete('Racing'); }
  if (S.has('Sports') && S.has('Casual')) S.delete('Casual');
  if (S.has('Shooter') && S.has('Strategy') && !explicitStrategy) S.delete('Strategy');
  return S;
}

// Remaining franchises / one-offs the two databases miss (matched on canonicalKey)
const TITLE_RULES = [
  [/^adventuresoftintin/, ['Action', 'Adventure']],
  [/^airconflicts/, ['Shooter']],
  [/^anotherworld/, ['Adventure', 'Platform']],
  [/^backtothefuture/, ['Adventure']],
  [/^batmanthetelltale/, ['Adventure']],
  [/^beerpong/, ['Casual']],
  [/^beingsport/, ['Sports']],
  [/^blastfactor/, ['Shooter']],
  [/^bravethegame/, ['Adventure', 'Platform']],
  [/^buzz/, ['Casual']],
  [/^castlevanialordsofshadows2/, ['Action']],
  [/^dancestar/, ['Music']],
  [/^deadrising2off/, ['Action']],
  [/^disneypixarcars/, ['Racing']],
  [/^disneysbolt/, ['Platform', 'Adventure']],
  [/^disneyuniverse/, ['Action', 'Adventure']],
  [/^dragonball.*(?:battleofz|zenkai)/, ['Action']],
  [/^dungeonsanddragonschroniclesofmystara/, ['Action']],
  [/^dynastywarriors8empires/, ['Action']],
  [/^easports.*(?:fifa|worldcup)|^fifa\d|^2014fifaworldcup/, ['Sports']],
  [/^eiyuusenki/, ['RPG']],
  [/^everybodysgolf/, ['Sports']],
  [/^fancypantsadventure/, ['Platform']],
  [/^feedingfrenzy/, ['Casual', 'Arcade']],
  [/^fightnightchampion/, ['Sports']],
  [/^finalfantasyx/, ['RPG']],
  [/^flowpromotion|^flow$/, ['Casual', 'Arcade']],
  [/^tomclancyghostreconfuturesoldier$/, ['Shooter']],
  [/^gosudoku/, ['Puzzle']],
  [/^gothamcityimpost/, ['Shooter']],
  [/^granturismo.*timetrial|^gtacademy/, ['Racing']],
  [/^(?:grandtheftauto)?gtaepisodesfromlibertycity|^grandtheftautoepisodesfromlibertycity/, ['Action', 'Adventure', 'Racing']],
  [/^guiltygear/, ['Action']],
  [/^hawx/, ['Shooter']],
  [/^highstakesvegasstrip/, ['Casual']],
  [/^hitmansniper/, ['Shooter']],
  [/^infamous/, ['Action', 'Adventure']],
  [/^invincibletiger/, ['Action']],
  [/^jurassicpark/, ['Adventure']],
  [/^kickass/, ['Action']],
  [/^killzone.*(?:multiplayer|behindthescenes)/, ['Shooter']],
  [/^kingsquest/, ['Adventure']],
  [/^legopiratesofthecaribbean/, ['Adventure']],
  [/^legendofkorra/, ['Action']],
  [/^lifeisstrange/, ['Adventure']],
  [/^marvelvscapcom/, ['Action']],
  [/^mesmerize/, ['Puzzle']],
  [/^metalgearonline/, ['Shooter']],
  [/^metalgearsolid3/, ['Action', 'Adventure']],
  [/^midnightclub/, ['Racing']],
  [/^mlb13theshow/, ['Sports']],
  [/^mxvsatx/, ['Racing']],
  [/^mxvsatv/, ['Racing']],
  [/^neogeostationkingoffighters|^neogeostationsamuraishowdown|^neogeostationfatalfury/, ['Action']],
  [/^ninokuni/, ['RPG']],
  [/^luftrausers/, ['Shooter']],
  [/^minecraftstorymode/, ['Adventure']],
  [/^pixeljunk.*album$/, []],
  [/^plantsvszombies$/, ['Puzzle', 'Casual']],
  [/^punchtimeexplosion/, ['Action']],
  [/^qlione/, ['Shooter']],
  [/^rankotsukigimes/, ['Action', 'Platform']],
  [/^redbaron/, ['Shooter']],
  [/^realsteel|^reelsteel/, ['Action']],
  [/^ridgeracer/, ['Racing']],
  [/^rugbyworldcup/, ['Sports']],
  [/^rustbucaneers/, ['Action', 'Adventure']],
  [/^sam(?:and|&)max/, ['Adventure']],
  [/^sbcg4ap|^strongbads/, ['Adventure']],
  [/^secretofmonkeyisland/, ['Adventure']],
  [/^segaclassics/, ['Action', 'Arcade']],
  [/^simpsonsarcadegame/, ['Action', 'Arcade']],
  [/^singstar/, ['Music']],
  [/^sirenbloodcurse/, ['Adventure']],
  [/^skydiving/, ['Sports']],
  [/^skylanders/, ['Action', 'Platform']],
  [/^starhawk/, ['Shooter']],
  [/^startrek/, ['Shooter', 'Action']],
  [/^strengthofthesword/, ['Action']],
  [/^superstacker/, ['Puzzle']],
  [/^superstreetfighter/, ['Action']],
  [/^talesfromtheborderlands/, ['Adventure']],
  [/^talesofmonkeyisland/, ['Adventure']],
  [/^tekken5/, ['Action']],
  [/^tmnt/, ['Action']],
  [/^topatoi/, ['Platform', 'Puzzle']],
  [/^trailofibnbattuta/, ['Action', 'Adventure']],
  [/^treasureofmontezuma/, ['Puzzle']],
  [/^turtlesintime|^tmntturtles/, ['Action']],
  [/^uncharted3multiplayer/, ['Shooter']],
  [/^voodoochronicles/, ['Adventure', 'Puzzle']],
  [/^walkingdeadmichonne/, ['Adventure']],
  [/^watchmen/, ['Action']],
  [/^whowantstobeamillionaire/, ['Casual']],
  [/^worms(?:$|[^a-z])/, ['Strategy', 'Arcade']],
  [/^yugioh/, ['Casual']],
  [/^doodle/, ['Puzzle']],
];
// Exact canonicalKey overrides for titles the sources/rules get wrong
const FORCE = {
  doodledevil: ['Puzzle'],
  doodlekingdom: ['Puzzle'],
  doodlegod: ['Puzzle'],
  finalfantasy132: ['RPG'],
  buzzjuniorrobojam: ['Casual'],
  mag: ['Shooter'],
  warhawk: ['Shooter'],
  zombietycoon2brainhovsrevenge: ['Strategy'],
  hakuokistoriesoftheshinsengumi: ['Adventure'],
  xblazelostmemories: ['Adventure'],
  luminessupernova: ['Puzzle'],
  ridetohellretribution: ['Action'],
  jetsetradio: ['Action', 'Platform'],
  nobynobyboy: ['Casual'],
  rotastic: ['Platform', 'Puzzle'],
  hellyeah: ['Action', 'Platform'],
  hellyeahwrathofthedeadrabbit: ['Platform'],
  goatsimulator: ['Simulator'],
  alienshooter: ['Shooter'],
  crimsonland: ['Shooter'],
  topgun: ['Shooter'],
  bureauxcomdeclassified: ['Shooter'],
  joust: ['Arcade', 'Action'],
  barbieandhersisterspuppyrescue: ['Casual'],
  youngjusticelegacy: ['Action', 'Adventure'],
  warp: ['Adventure', 'Puzzle'],
  plantsvszombiesgardenwarfare: ['Shooter'],
  stardrone: ['Shooter'],
  armouredcoreverdictday: ['Action'],
  armoredcoreverdictday: ['Action'],
  aabsanimals: ['Casual'],
  aquatopia: ['Casual'],
  myaquarium: ['Casual'],
  daretofly: ['Shooter'],
  blazingangels2secretmissionsofwwii: ['Shooter'],
  apeescape: ['Platform'],
  wwe2k17: ['Action'],
  ratchetdeadlocked: ['Action', 'Platform', 'Shooter'],
  ratchetandclankacrackintime: ['Action', 'Adventure', 'Platform'],
  grandtheftauto5: ['Action', 'Adventure'],
  deadspace: ['Adventure', 'Shooter'],
  deadspace2: ['Adventure', 'Shooter'],
  deadspace3: ['Adventure', 'Shooter'],
  borderlands: ['Shooter', 'RPG'],
  borderlandsthepresequel: ['Shooter', 'RPG'],
  batmanarkhamorigins: ['Action', 'Adventure'],
  airconflictssecretwars: ['Shooter'],
};

// ---- build --------------------------------------------------------------------
const flat = [];
const seenCid = new Set();
const stats = { rows: 0, psx: 0, ps2: 0, demo: 0, badurl: 0, dup: 0, region: 0, nolic: 0, emptyrap: 0, kept: 0, titles: 0, covtitle: 0, dupver: 0, hex: 0, repo: 0, none: 0, cover: 0, igdbcover: 0, igdbonly: 0, dlcrows: 0, dlckept: 0, dlcgames: 0 };
const hexRe = /^[0-9A-Fa-f]{32}$/;
const REGIONS_KEPT = new Set(['US', 'EU']);

// licence decision shared by games and DLCs (null = not usable)
function resolve_licence(cidU, rapCol) {
  const le = licByCid.get(cidU);
  const lf = le && le.f && /^[A-Za-z0-9._-]+\.rap$/i.test(le.f) ? le.f : '';
  const lfBytes = lf ? rapSize.get(lf.toUpperCase()) : undefined;
  if (hexRe.test(rapCol)) return { rk: 'hex', rh: rapCol.toUpperCase() };
  if (le && le.s === 'available' && lfBytes === 16) return { rk: 'repo', rh: '' };
  if (le && le.s === 'not-required') return { rk: 'none', rh: '' };
  if (/^NOT\s+(?:REQUIRED|NEEDED)$/i.test(rapCol)) return { rk: 'none', rh: '' };
  // tree was truncated / file missing from tree listing: still try the repo
  if (le && le.s === 'available' && lf && lfBytes === undefined) return { rk: 'repo', rh: '' };
  return null;
}

for (const line of lines) {
  const f = line.split('\t');
  if (f.length < 9) continue;
  stats.rows++;
  const tid = (f[C.tid] || '').trim();
  const region = (f[C.region] || '').trim();
  const name = (f[C.name] || '').trim();
  const pkg = (f[C.pkg] || '').trim();
  const rapCol = (f[C.rap] || '').trim();
  const cid = (f[C.cid] || '').trim();
  const date = (f[C.date] || '').trim().slice(0, 10);
  const size = parseInt(f[C.size] || '0', 10) || 0;

  if (!tid || !name || !cid) continue;
  if (!REGIONS_KEPT.has(region)) { stats.region++; continue; } // US / EU releases only
  if (/\(PSX\)/i.test(name)) { stats.psx++; continue; }
  if (/\(PS2\)/i.test(name)) { stats.ps2++; continue; }
  {
    const drop = dropNonPs3(tid, name, size);
    if (drop) { stats[drop] = (stats[drop] || 0) + 1; continue; }
  }
  if (isDemoLikeTitle(name)) { stats.demo++; continue; }
  if (!/^https?:\/\//i.test(pkg)) { stats.badurl++; continue; }
  const cidU = cid.toUpperCase();
  if (seenCid.has(cidU)) { stats.dup++; continue; }

  // licence decision
  const le = licByCid.get(cidU);
  const lic = resolve_licence(cidU, rapCol);
  if (!lic) {
    if (le && le.s === 'available') stats.emptyrap++; else stats.nolic++;
    continue;
  }
  const rk = lic.rk, rh = lic.rh;

  seenCid.add(cidU);
  const ts = date ? Math.floor(Date.parse(date + 'T00:00:00Z') / 1000) || 0 : 0;
  const icov = igdbCover(tid);
  const entry = {
    id: flat.length + 1,
    tid,
    cid,
    t: name,
    r: region,
    sz: size,
    d: date,
    ts,
    u: pkg,
    rk,
    cv: covers.has(tid) ? 1 : 0,
  };
  if (rh) entry.rh = rh;
  if (icov) entry.cu = icov;
  flat.push(entry);
  stats[rk]++;
  if (entry.cv) stats.cover++;
  if (icov) { stats.igdbcover++; if (!entry.cv) stats.igdbonly++; }
}

// ---- DLCs (same PSN-Content database, dlcs.tsv) ---------------------------------
// Each DLC row carries the base game's Title ID in the Title ID column. Attach
// them to the regional variant with that Title ID so the store downloads a game's
// region-matched add-ons automatically along with the package and its RAP.
const dlcRaw = fs.existsSync(FILES.dlcs) ? fs.readFileSync(FILES.dlcs, 'utf8').replace(/^\uFEFF/, '') : '';
const dlcLines = dlcRaw.split(/\r?\n/).filter((l) => l.trim());
const dlcsByTid = new Map(); // Title ID -> [{cid,n,sz,u,rk,rh?}]
if (dlcLines.length) {
  const dh = dlcLines.shift().split('\t');
  const dcol = (name) => dh.indexOf(name);
  const D = {
    tid: dcol('Title ID'), name: dcol('Name'), pkg: dcol('PKG direct link'), rap: dcol('RAP'),
    cid: dcol('Content ID'), size: dcol('File Size'),
  };
  for (const line of dlcLines) {
    const f = line.split('\t');
    if (f.length < 9) continue;
    stats.dlcrows++;
    const tid = (f[D.tid] || '').trim();
    const name = (f[D.name] || '').trim();
    const pkg = (f[D.pkg] || '').trim();
    const rapCol = (f[D.rap] || '').trim();
    const cid = (f[D.cid] || '').trim();
    const size = parseInt(f[D.size] || '0', 10) || 0;
    if (!tid || !name || !cid) continue;
    if (!/^https?:\/\//i.test(pkg)) continue;
    const cidU = cid.toUpperCase();
    if (seenCid.has(cidU)) continue;
    const lic = resolve_licence(cidU, rapCol);
    if (!lic) continue;
    seenCid.add(cidU);
    const e = { cid, n: name, sz: size, u: pkg, rk: lic.rk };
    if (lic.rh) e.rh = lic.rh;
    let list = dlcsByTid.get(tid);
    if (!list) { list = []; dlcsByTid.set(tid, list); }
    list.push(e);
    stats.dlckept++;
  }
}

// ---- group regional versions of the same game under ONE title ------------------
// Grouping key: canonicalKey(title) - sorted so US comes first inside a group.
const REGION_ORDER = { US: 0, EU: 1, JP: 2, ASIA: 3 };
function variant_sort(a, b) {
  const ra = REGION_ORDER[a.r] ?? 9, rb = REGION_ORDER[b.r] ?? 9;
  return ra - rb || a.id - b.id;
}

const groups = new Map();
for (const e of flat) {
  const key = canonicalKey(e.t) || ('#' + e.id);
  let g = groups.get(key);
  if (!g) { g = { key, variants: [] }; groups.set(key, g); }
  g.variants.push(e);
}

// genre resolution for one grouped title
const genreDebug = [];
function titleCategories(key, vars) {
  const forced = FORCE[key];
  if (forced) return forced;
  const ss = ssByKey.get(key);
  if (ss && ss.size) {
    const cats = [...postClean(ss, false)];
    if (process.env.CAT_DEBUG) genreDebug.push([key, 'ss', cats.join('+')]);
    if (cats.length) return cats;
  }
  // IGDB fallback: union the genres of every variant's Title ID
  const names = new Set();
  for (const v of vars) {
    const e = igdbGames[v.tid];
    for (const g of ((e && e[2] && e[2].genres) || [])) if (g && g.name) names.add(g.name);
  }
  if (names.size) {
    const cats = igdbCategories([...names]);
    if (cats.size) { if (process.env.CAT_DEBUG) genreDebug.push([key, 'igdb:' + [...names].join(','), [...cats].join('+')]); return [...cats]; }
  }
  for (const [re, cats] of TITLE_RULES) if (re.test(key)) { if (process.env.CAT_DEBUG) genreDebug.push([key, 'rule', cats.join('+')]); return cats; }
  if (process.env.CAT_DEBUG) genreDebug.push([key, 'none', '']);
  return [];
}

const out = [];
let multi = 0, extra_versions = 0;
const genreCount = new Map();
for (const g of groups.values()) {
  // one variant per Title ID: a title can be listed under several Content IDs
  // (trial-to-full / full / bundle); keep the full-game entry, drop the trial one.
  const byTid = new Map();
  for (const v of g.variants.sort(variant_sort)) {
    const prev = byTid.get(v.tid);
    if (!prev) { byTid.set(v.tid, v); continue; }
    const vTrial = /\(\s*trial to full\s*\)/i.test(v.t);
    const pTrial = /\(\s*trial to full\s*\)/i.test(prev.t);
    if (pTrial && !vTrial) byTid.set(v.tid, v);
    stats.dupver++;
  }
  const vars = [...byTid.values()].sort(variant_sort);
  if (!vars.length) continue;
  if (process.env.CAT_DUMP) fs.appendFileSync(process.env.CAT_DUMP, g.key + '\t' + vars.map((v) => v.t).join(' || ') + '\n');
  const gid = vars[0].id;
  // display name: the cleanest, most common variant name ("Call of Duty: Black
  // Ops II" over "... (England/France)" and "... Black Ops 2")
  const counts = new Map();
  for (const v of vars) {
    const nm = display_title(v.t);
    let c = counts.get(nm);
    if (!c) { c = { n: 0, v }; counts.set(nm, c); }
    c.n++;
  }
  let title = display_title(vars[0].t) || vars[0].t, bestScore = -Infinity;
  for (const [nm, c] of counts) {
    const raw = c.v.t;
    const clean = !/\(\s*(?:trial to full|downloader[^)]*|version [^)]*)\s*\)/i.test(raw)
      && !/(?:\s-\s|\()\s*(?:DE|EU|US|GER|FRA|ANZ|TUR|English|German|French|Russian|Polish|Italy|England)\b/i.test(raw)
      && !/deluxe|director'?s? cut|gold edition|goty|game of the year|digital (?:edition|version)|ultimate edition|complete (?:edition|collection)|templar edition|legion edition/i.test(raw);
    const score = (clean ? 1e6 : 0) + c.n * 1e3 - nm.length;
    if (score > bestScore) { bestScore = score; title = nm; }
  }
  title = display_title(title) || vars[0].t;

  const entry = {
    id: gid,
    t: title,
    v: vars.map((v) => {
      const o = { id: v.id, tid: v.tid, cid: v.cid, r: v.r, sz: v.sz, d: v.d, ts: v.ts, u: v.u, rk: v.rk, cv: v.cv };
      if (v.rh) o.rh = v.rh;
      if (v.cu) o.cu = v.cu;
      const dl = dlcsByTid.get(v.tid);
      if (dl && dl.length) o.dlc = dl;
      return o;
    }),
  };
  const cats = titleCategories(g.key, vars);
  let gmask = 0;
  for (const c of cats) {
    const b = GBIT.get(c);
    if (!b) continue;
    gmask |= b;
    genreCount.set(c, (genreCount.get(c) || 0) + 1);
  }
  if (gmask) entry.g = gmask;
  if (entry.v.some((x) => x.dlc)) stats.dlcgames++;
  out.push(entry);
  if (vars.length > 1) { multi++; extra_versions += vars.length - 1; }
  stats.kept++; // variants kept in the catalogue
  stats.titles++;
  if (entry.v.some((x) => x.cv || x.cu)) stats.covtitle++;
  else stats.nocover = (stats.nocover || 0) + 1;
}

out.sort((a, b) => a.t.localeCompare(b.t, 'en', { sensitivity: 'base' }) || a.id - b.id);

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, out.map((e) => JSON.stringify(e)).join('\n') + '\n');

stats.titles_multi = multi;
stats.versions_extra = extra_versions;
stats.no_genre = out.filter((e) => !e.g).length;
stats.genres = Object.fromEntries([...genreCount.entries()].sort((a, b) => b[1] - a[1]));
if (process.env.CAT_DEBUG) fs.writeFileSync(process.env.CAT_DEBUG, genreDebug.map((r) => r.join('\t')).join('\n') + '\n');
console.log('catalogue:', stats);
console.log(`wrote ${out.length} titles (${flat.length} regional versions, ${multi} titles have several) -> ${path.relative(ROOT, OUT)} (${fs.statSync(OUT).size} bytes)`);
