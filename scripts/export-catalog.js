// Génère le dossier export/ à la racine du dépôt à partir des catalogues publiés
// dans public/ : index.json, un fichier par plateforme et par type, un export
// complet (JSON + .json.gz). Lancé par le workflow après la construction des catalogues.
//   node scripts/export-catalog.js

import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const PUBLIC_CATALOGS_DIR = path.join(PUBLIC_DIR, 'catalogs');
const EXPORT_DIR = path.join(ROOT, 'export');
const EXPORT_CATALOGS_DIR = path.join(EXPORT_DIR, 'catalogs');

const SCHEMA_VERSION = 1;

const NPS_CATALOGS = [
  { id: 'nps-ps3-games', platform: 'PS3', type: 'games', label: 'NoPayStation PS3 · Jeux' },
  { id: 'nps-ps3-dlc', platform: 'PS3', type: 'dlc', label: 'NoPayStation PS3 · DLC' },
  { id: 'nps-psv-games', platform: 'PSV', type: 'games', label: 'NoPayStation PS Vita · Jeux' },
  { id: 'nps-psv-dlc', platform: 'PSV', type: 'dlc', label: 'NoPayStation PS Vita · DLC' },
  { id: 'nps-psv-updates', platform: 'PSV', type: 'updates', label: 'NoPayStation PS Vita · Mises à jour' },
  { id: 'nps-psp-games', platform: 'PSP', type: 'games', label: 'NoPayStation PSP · Jeux' },
  { id: 'nps-psp-dlc', platform: 'PSP', type: 'dlc', label: 'NoPayStation PSP · DLC' },
  { id: 'nps-psp-updates', platform: 'PSP', type: 'updates', label: 'NoPayStation PSP · Mises à jour' },
  { id: 'nps-psx-games', platform: 'PSX', type: 'games', label: 'NoPayStation PS1 · Jeux' },
  { id: 'nps-psm-games', platform: 'PSM', type: 'games', label: 'NoPayStation PS Mobile · Jeux' },
];
const NPS_IDS = new Set(NPS_CATALOGS.map((c) => c.id));

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf-8'));
}

function writeJson(file, data) {
  fs.writeFileSync(file, JSON.stringify(data), 'utf-8');
}

function countBy(list, key) {
  const out = {};
  for (const item of list) {
    const v = item && item[key] != null ? String(item[key]) : '(inconnu)';
    out[v] = (out[v] || 0) + 1;
  }
  return out;
}

function main() {
  const mainPath = path.join(PUBLIC_DIR, 'catalog_database.json');
  if (!fs.existsSync(mainPath)) {
    console.error(`✗ Fichier introuvable : ${mainPath}`);
    process.exit(1);
  }

  const mainEntries = readJson(mainPath);
  if (!Array.isArray(mainEntries)) {
    console.error('✗ catalog_database.json doit être un tableau.');
    process.exit(1);
  }

  // Entrées NoPayStation : un fichier par plateforme et par type.
  const npsByCatalog = {};
  for (const cat of NPS_CATALOGS) {
    const file = path.join(PUBLIC_CATALOGS_DIR, `${cat.id}.json`);
    npsByCatalog[cat.id] = fs.existsSync(file) ? readJson(file) : [];
    if (!Array.isArray(npsByCatalog[cat.id])) npsByCatalog[cat.id] = [];
  }

  fs.mkdirSync(EXPORT_CATALOGS_DIR, { recursive: true });
  // Nettoyer les anciens fichiers générés du dossier catalogs/
  for (const f of fs.readdirSync(EXPORT_CATALOGS_DIR)) {
    if (f.endsWith('.json')) fs.unlinkSync(path.join(EXPORT_CATALOGS_DIR, f));
  }

  const generatedAt = new Date().toISOString();
  const files = [];

  // 1. Base principale (non NoPayStation) : un fichier par plateforme.
  const mainPlatforms = Array.from(new Set(mainEntries.map((g) => g.category || 'Autre'))).sort();
  const baseGroups = [];
  for (const platform of mainPlatforms) {
    const list = mainEntries.filter((g) => (g.category || 'Autre') === platform);
    const id = `base-${String(platform).toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
    const relPath = `export/catalogs/${id}.json`;
    writeJson(path.join(EXPORT_CATALOGS_DIR, `${id}.json`), list);
    const size = fs.statSync(path.join(EXPORT_CATALOGS_DIR, `${id}.json`)).size;
    baseGroups.push({
      path: relPath,
      kind: 'catalog',
      group: 'base',
      platform,
      type: 'all',
      label: `${platform} · Catalogue principal`,
      count: list.length,
      bytes: size,
    });
  }

  // 2. NoPayStation : un fichier par plateforme et par type.
  const npsGroups = [];
  for (const cat of NPS_CATALOGS) {
    const list = npsByCatalog[cat.id];
    const relPath = `export/catalogs/${cat.id}.json`;
    const absPath = path.join(EXPORT_CATALOGS_DIR, `${cat.id}.json`);
    writeJson(absPath, list);
    npsGroups.push({
      path: relPath,
      kind: 'catalog',
      group: 'nopaystation',
      platform: cat.platform,
      type: cat.type,
      label: cat.label,
      count: list.length,
      bytes: fs.statSync(absPath).size,
    });
  }

  // 3. Export complet : un seul JSON avec toutes les entrées.
  const npsEntries = NPS_CATALOGS.flatMap((cat) => npsByCatalog[cat.id]);
  const allEntries = [...mainEntries, ...npsEntries];

  const categories = Array.from(new Set(allEntries.map((g) => g && g.category).filter(Boolean))).sort();
  const npsTypes = Array.from(new Set(npsEntries.map((g) => g && g.npsType).filter(Boolean))).sort();

  const full = {
    schemaVersion: SCHEMA_VERSION,
    generatedAt,
    description: 'Export complet du catalogue evoX CoreOS Pegasus Store (catalogue principal + NoPayStation).',
    totals: {
      entries: allEntries.length,
      mainEntries: mainEntries.length,
      npsEntries: npsEntries.length,
    },
    categories,
    npsTypes,
    counts: {
      byCategory: countBy(allEntries, 'category'),
      byCatalogSource: countBy(allEntries, 'catalogSource'),
      byNpsType: countBy(npsEntries, 'npsType'),
    },
    entries: allEntries,
  };

  const fullJson = JSON.stringify(full);
  const fullPath = path.join(EXPORT_DIR, 'catalog_full.json');
  fs.writeFileSync(fullPath, fullJson, 'utf-8');
  const gzPath = path.join(EXPORT_DIR, 'catalog_full.json.gz');
  const gz = zlib.gzipSync(Buffer.from(fullJson, 'utf-8'), { level: 9 });
  fs.writeFileSync(gzPath, gz);

  files.push(
    {
      path: 'export/catalog_full.json',
      kind: 'full',
      format: 'json',
      compressed: false,
      label: 'Export complet (tous les catalogues)',
      count: allEntries.length,
      bytes: fs.statSync(fullPath).size,
    },
    {
      path: 'export/catalog_full.json.gz',
      kind: 'full',
      format: 'json.gz',
      compressed: true,
      label: 'Export complet compressé (gzip)',
      count: allEntries.length,
      bytes: fs.statSync(gzPath).size,
      uncompressedBytes: fs.statSync(fullPath).size,
    },
    ...baseGroups,
    ...npsGroups
  );

  // 4. Index général.
  const index = {
    schemaVersion: SCHEMA_VERSION,
    generatedAt,
    description: 'Point d’entrée de l’export : liste des fichiers, compteurs et catégories.',
    docs: {
      readme: 'export/README.md',
      structure: 'export/STRUCTURE.md',
    },
    totals: {
      entries: allEntries.length,
      mainEntries: mainEntries.length,
      npsEntries: npsEntries.length,
      files: files.length,
    },
    categories,
    platforms: Array.from(new Set(allEntries.map((g) => g && g.category).filter(Boolean))).sort(),
    npsTypes,
    counts: {
      byCategory: countBy(allEntries, 'category'),
      byCatalogSource: countBy(allEntries, 'catalogSource'),
      byNpsType: countBy(npsEntries, 'npsType'),
    },
    files,
    documentation: [
      'export/README.md : présentation des fichiers et de leur utilisation.',
      'export/STRUCTURE.md : structure complète des fichiers et description des champs.',
    ],
  };
  writeJson(path.join(EXPORT_DIR, 'index.json'), index);

  console.log('✓ Export généré dans export/ :');
  console.log(`  Entrées : ${allEntries.length} (principal ${mainEntries.length}, NoPayStation ${npsEntries.length})`);
  console.log(`  catalog_full.json : ${(fs.statSync(fullPath).size / 1024 / 1024).toFixed(2)} Mo`);
  console.log(`  catalog_full.json.gz : ${(fs.statSync(gzPath).size / 1024 / 1024).toFixed(2)} Mo`);
  console.log(`  Fichiers par plateforme/type : ${baseGroups.length + npsGroups.length}`);
}

main();
