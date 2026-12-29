// Normalisation et comparaison des titres pour les scrapers NoPayStation
// (ScreenScraper et Libretro partagent ces fonctions).

const REGION_PAREN_RE = /\((?:USA|US|Europe|EU|Japan|JP|Asia|Korea|France|FR|German|Germany|Spanish|Spain|Italian|Italy|Australia|UK|Canada|Netherlands|Sweden|Russia|Brazil|China|Taiwan|World)(?:\s*,\s*[^)]*)?\)/gi;

// Retire les symboles de marque (™ ® ©) sans toucher au reste.
export function stripMarks(title) {
  return String(title || '').replace(/[\u2122\u00AE\u00A9]/g, ' ');
}

// Nettoie un titre pour la recherche : symboles, balises de région, mots d'édition.
export function cleanTitle(title) {
  return stripMarks(title)
    .replace(REGION_PAREN_RE, ' ')
    .replace(/\b(?:French Version|English Version|Japanese Version|German Version|Spanish Version|Italian Version|Trial Version|Free to Play)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Sépare les mots collés en camelCase : "PlayStationMove" -> "Play Station Move".
export function splitCamel(title) {
  return String(title || '')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2');
}

// Retire les suffixes d'édition : "Digital", "Complete", "Trial Version", "Demo", "Beta", "Free to Play".
export function stripEditionSuffix(title) {
  return String(title || '')
    .replace(/(?:\s*[-–:]\s*|\s+)(?:Digital|Complete|Trial(?: Version)?|Demo|Beta|Free to Play)\b.*$/i, '')
    .trim();
}

// Garde seulement la partie avant le sous-titre (" - " ou " : ").
export function stripSubtitle(title) {
  return String(title || '').split(/\s+[-–]\s+|:\s+|\s+:\s*/)[0].trim();
}

// Forme comparable : minuscules, sans accents ni ponctuation, mots vides retirés.
export function normalizeComparable(title) {
  return splitCamel(String(title || '').normalize('NFD').replace(/[\u0300-\u036f]/g, ''))
    .replace(/[\u2122\u00AE\u00A9]/g, ' ')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\b(?:the|a|an)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Liste ordonnée de requêtes de secours pour un titre NoPayStation.
export function buildQueries(title) {
  const base = cleanTitle(title);
  const out = [];
  const add = (s) => {
    const v = splitCamel(s).replace(/\s+/g, ' ').trim();
    if (!v) return;
    const norm = normalizeComparable(v);
    if (!norm) return;
    if (!out.some((x) => normalizeComparable(x) === norm)) out.push(v);
  };
  add(base);
  const noSuffix = stripEditionSuffix(base);
  add(noSuffix);
  const short = stripSubtitle(noSuffix);
  add(short);
  // Variante sans camelCase forcé (utile pour certains titres officiels)
  const addRaw = (s) => {
    const v = String(s || '').replace(/\s+/g, ' ').trim();
    if (!v) return;
    const norm = normalizeComparable(v);
    if (!norm) return;
    if (!out.some((x) => normalizeComparable(x) === norm)) out.push(v);
  };
  addRaw(base);
  addRaw(noSuffix);
  addRaw(short);
  return out;
}

function countCommonTokens(qTokens, cTokens) {
  let common = 0;
  for (const t of qTokens) {
    if (cTokens.has(t)) { common++; continue; }
    for (const c of cTokens) {
      const shorter = Math.min(t.length, c.length);
      if (shorter >= 4 && (t.includes(c) || c.includes(t))) { common++; break; }
    }
  }
  return common;
}

export function titleScore(queryTitle, candidateTitle) {
  const q = normalizeComparable(queryTitle);
  const c = normalizeComparable(candidateTitle);
  if (!q || !c) return 0;
  if (q === c) return 1;
  const qCompact = q.replace(/ /g, '');
  const cCompact = c.replace(/ /g, '');
  if (qCompact && qCompact === cCompact) return 0.99;
  // Contenance sur des mots entiers : "final fantasy vi" ne doit pas matcher "final fantasy vii".
  if (q.length >= 5 && c.length >= 5 && (` ${q} `.includes(` ${c} `) || ` ${c} `.includes(` ${q} `))) {
    const ratio = Math.min(q.length, c.length) / Math.max(q.length, c.length);
    return 0.7 + 0.25 * ratio;
  }
  const qTokens = new Set(q.split(' ').filter(Boolean));
  const cTokens = new Set(c.split(' ').filter(Boolean));
  const common = countCommonTokens(qTokens, cTokens);
  const union = qTokens.size + cTokens.size - common;
  const jaccard = union > 0 ? common / union : 0;
  const prefixBonus = q.startsWith(c) || c.startsWith(q) ? 0.1 : 0;
  return Math.min(0.95, jaccard + prefixBonus);
}

// Meilleur score entre plusieurs requêtes et plusieurs noms candidats.
export function bestTitleScore(queryTitles, candidateTitles) {
  const queries = Array.isArray(queryTitles) ? queryTitles : [queryTitles];
  const names = Array.isArray(candidateTitles) ? candidateTitles : [candidateTitles];
  let best = { score: 0, name: '', query: '' };
  for (const q of queries) {
    for (const name of names) {
      const score = titleScore(q, name);
      if (score > best.score) best = { score, name, query: q };
    }
  }
  return best;
}
