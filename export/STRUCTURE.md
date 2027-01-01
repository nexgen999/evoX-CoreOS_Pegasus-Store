# Structure de l'export

Ce document décrit tous les fichiers du dossier `export/` et tous les champs des
entrées, pour qu'un futur programme (Fedora, mobile, PS5, web) puisse tout lire sans
deviner.

- Fichiers publiés sur GitHub Pages : `https://nexgen999.github.io/evoX-CoreOS_Pegasus-Store/export/...`
  (une seule version en ligne, la dernière ; non commités dans le dépôt).
- Encodage : **UTF-8**, sans BOM.
- Format : **JSON** (RFC 8259).
- `export/catalog_full.json.gz` : même contenu que `export/catalog_full.json`, compressé
  en gzip (décompresser avant de parser).
- Version de schéma : `schemaVersion` = `1` (champ présent dans `index.json` et
  `catalog_full.json`).

---

## 1. `export/index.json`

Point d'entrée. Objet JSON unique :

| Champ | Type | Description |
| --- | --- | --- |
| `schemaVersion` | nombre | Version du format. Vaut `1`. Si elle change, adapter le lecteur. |
| `generatedAt` | chaîne ISO 8601 | Date et heure UTC de génération (ex. `2026-12-30T02:14:00.000Z`). |
| `description` | chaîne | Texte court de présentation. |
| `docs` | objet | `{ readme, structure }` : chemins relatifs des documents. |
| `totals` | objet | `entries` (toutes entrées), `mainEntries` (catalogue principal), `npsEntries` (NoPayStation), `files` (nombre de fichiers listés). |
| `categories` | tableau de chaînes | Catégories présentes : `PS5`, `PS4`, `PS3`, `Homebrew`, `PSV`, `PSP`, `PSX`, `PSM`. |
| `platforms` | tableau de chaînes | Identique à `categories` (plateformes du catalogue). |
| `npsTypes` | tableau de chaînes | Types NoPayStation présents : `Jeu`, `DLC`, `Mise à jour`. |
| `counts` | objet | `byCategory`, `byCatalogSource`, `byNpsType` : compteurs (`{ "valeur": nombre }`). |
| `files` | tableau d'objets | Liste de tous les fichiers de données (voir ci-dessous). |
| `documentation` | tableau de chaînes | Rappel des documents. |

Objet d'une entrée de `files` :

| Champ | Type | Description |
| --- | --- | --- |
| `path` | chaîne | Chemin relatif depuis la racine du site (ex. `export/catalogs/nps-ps3-games.json`). URL finale : `https://nexgen999.github.io/evoX-CoreOS_Pegasus-Store/<path>`. |
| `kind` | chaîne | `full` (export complet) ou `catalog` (sous-ensemble). |
| `format` | chaîne | `json` ou `json.gz` (uniquement pour `kind: "full"`). |
| `compressed` | booléen | `true` si gzip (uniquement pour `kind: "full"`). |
| `group` | chaîne | Pour `kind: "catalog"` : `base` (catalogue principal) ou `nopaystation`. |
| `platform` | chaîne | Plateforme du fichier : `PS3`, `PS4`, `PS5`, `Homebrew`, `PSV`, `PSP`, `PSX`, `PSM`. |
| `type` | chaîne | `all` pour le catalogue principal, sinon `games`, `dlc` ou `updates`. |
| `label` | chaîne | Libellé lisible du fichier. |
| `count` | nombre | Nombre d'entrées dans le fichier. |
| `bytes` | nombre | Taille du fichier en octets. |
| `uncompressedBytes` | nombre | (uniquement `.json.gz`) taille décompressée en octets. |

---

## 2. `export/catalog_full.json`

Export unique, tout le catalogue. Objet JSON :

| Champ | Type | Description |
| --- | --- | --- |
| `schemaVersion` | nombre | Version du format (`1`). |
| `generatedAt` | chaîne ISO 8601 | Date de génération (UTC). |
| `description` | chaîne | Texte court. |
| `totals` | objet | `{ entries, mainEntries, npsEntries }`. |
| `categories` | tableau de chaînes | Catégories présentes. |
| `npsTypes` | tableau de chaînes | Types NoPayStation présents. |
| `counts` | objet | `{ byCategory, byCatalogSource, byNpsType }`. |
| `entries` | tableau d'entrées | **Toutes** les entrées (catalogue principal puis NoPayStation). Voir section 4. |

Ordre des entrées : catalogue principal (PS5, PS4, PS3, Homebrew) puis NoPayStation
(PS3 jeux, PS3 DLC, PSV jeux, PSV DLC, PSV mises à jour, PSP jeux, PSP DLC, PSP mises à
jour, PSX jeux, PSM jeux). Ne pas dépendre de cet ordre : trier soi-même si besoin.

## 3. `export/catalogs/*.json`

Chaque fichier est un **tableau JSON** d'entrées (même structure que `entries` de
`catalog_full.json`) :

- `base-<plateforme>.json` : entrées du catalogue principal pour une plateforme
  (`base-ps5.json`, `base-ps4.json`, `base-ps3.json`, `base-homebrew.json`).
  Le champ `catalogSource` varie (blackbox, pippo, dlps, pfs, superpsx, padrino,
  evox, homebrew, ps3).
- `nps-<plateforme>-<type>.json` : entrées NoPayStation pour une plateforme et un type.
  Le champ `catalogSource` vaut l'identifiant du fichier (ex. `nps-ps3-games`).

Ces fichiers contiennent exactement les mêmes entrées que `catalog_full.json` (mêmes
champs, mêmes valeurs). Le découpage sert seulement à charger moins de données.

---

## 4. Entrée (jeu, DLC ou mise à jour)

Chaque entrée est un objet JSON. Tous les champs ne sont pas toujours présents :
les champs **optionnels** sont indiqués. Une app doit tolérer leur absence.

### 4.1 Champs communs

| Champ | Type | Obligatoire | Description |
| --- | --- | --- | --- |
| `id` | chaîne | oui | Identifiant unique de l'entrée dans l'export (ex. `blackbox-PPSA05132-0-sifu`, `nps-ps3-games-NPEB00113-1-callofdutyclassicfrenchversion`). Sert de clé pour les listes, favoris, cache. |
| `titleId` | chaîne | oui | Identifiant du titre (ex. `PPSA05132`, `NPEB00113`, `PCSA00001`), ou `N/A` si inconnu. Plusieurs entrées peuvent partager le même `titleId` (jeu + DLC + mises à jour, ou plusieurs régions). |
| `title` | chaîne | oui | Nom affichable du titre. |
| `normalizedTitle` | chaîne | oui | Nom nettoyé (sans symboles de marque, espaces normalisés). Utile pour la recherche. |
| `category` | chaîne | oui | Plateforme : `PS5`, `PS4`, `PS3`, `Homebrew`, `PSV`, `PSP`, `PSX` ou `PSM`. |
| `catalogSource` | chaîne | oui | Source du catalogue. Voir la liste en 4.4. |
| `catalogSourceName` | chaîne | oui | Libellé lisible de la source (ex. `BlackBox Catalog`, `NoPayStation PS3 · Jeux`). |
| `version` | chaîne | oui | Version du contenu, préfixée `v` (ex. `v1.00`, `v1.01`). |
| `size` | chaîne | oui | Taille lisible (ex. `942 MB`, `Inconnu`). |
| `sizeBytes` | nombre | oui | Taille en octets (`0` si inconnue). |
| `genres` | tableau de chaînes | oui | Genres ou catégories. Pour NoPayStation : `["Jeu"]`, `["DLC"]` ou `["Mise à jour"]`. Pour le catalogue principal : genres RAWG (ex. `Action`, `Fighting`) ou `[category]` par défaut. |
| `icon` | chaîne | oui | URL de la jaquette. Peut être l'image par défaut (voir 4.5). |
| `description` | chaîne | oui | Description du jeu (français ou anglais selon la source). Pour NoPayStation : texte court généré. |
| `links` | tableau d'objets | oui | Liens de téléchargement ou de fiche. Voir 4.2. Peut être vide. |
| `hasUpdates` | booléen | oui | `true` si l'entrée est un DLC ou une mise à jour (ou si le jeu a des mises à jour disponibles). |
| `releaseDate` | chaîne `AAAA-MM-JJ` | non | Date de sortie ou de dernière modification. |
| `npsType` | chaîne | non (NoPayStation seulement) | `Jeu`, `DLC` ou `Mise à jour`. Présent sur toutes les entrées `nps-*`. |
| `rap` | chaîne hexadécimale 32 caractères | non (NoPayStation seulement) | Code RAP du PKG, quand la source le fournit. |
| `iconSource` | chaîne | non | Origine de la jaquette : `ps3-cover`, `screenscraper`, `libretro` ou `steamgriddb`. Absent si jaquette d'origine ou par défaut. |
| `screenshots` | tableau de chaînes (URL) | non | Captures d'écran (souvent 1 à 6). |

### 4.2 Objet `links[]`

| Champ | Type | Obligatoire | Description |
| --- | --- | --- | --- |
| `name` | chaîne | oui | Nom du lien (ex. `Mirror`, ou nom du jeu avec la région). |
| `url` | chaîne | oui | URL du lien (`http://` ou `https://`). |
| `type` | chaîne | oui | `Base Game`, `Update`, `DLC`, `Mirror` ou `Fichier`. |
| `size` | chaîne | non | Taille lisible du fichier (NoPayStation). |
| `version` | chaîne | non | Version du fichier (NoPayStation, si différente de `v1.00`). |

### 4.3 Champs optionnels du catalogue principal (enrichissement RAWG)

Présents surtout sur les entrées `base-*` enrichies par RAWG.io (pas sur NoPayStation) :

| Champ | Type | Description |
| --- | --- | --- |
| `rating` | nombre | Note RAWG (ex. `4.06`). |
| `metacritic` | nombre | Note Metacritic (ex. `79`). |
| `metacriticUrl` | chaîne (URL) | Page Metacritic du jeu. |
| `rawgId` | nombre | Identifiant RAWG.io. |
| `rawgSlug` | chaîne | Identifiant textuel RAWG.io. |
| `banner` | chaîne (URL) | Image large (bannière) du jeu. |
| `developers` | tableau de chaînes | Développeurs. |
| `publishers` | tableau de chaînes | Éditeurs. |
| `esrb` | chaîne | Classification ESRB (ex. `Teen`). |
| `playtime` | nombre | Durée de vie moyenne en heures (donnée RAWG). |
| `website` | chaîne (URL) | Site officiel. |
| `redditUrl` | chaîne (URL) | Page Reddit du jeu. |
| `tags` | tableau de chaînes | Tags RAWG (ex. `Singleplayer`, `Third Person`). |
| `enrichedAt` | chaîne ISO 8601 | Date du dernier enrichissement RAWG. |

### 4.4 Valeurs de `catalogSource`

| Valeur | Groupe | Signification |
| --- | --- | --- |
| `blackbox` | base | BlackBox Catalog (PS5). |
| `pippo` | base | Pippo Catalog (PS5). |
| `dlps` | base | DLPS Catalog (PS5). |
| `pfs` | base | PFS Catalog (PS5). |
| `superpsx` | base | SuperPSX Catalog (PS5). |
| `padrino` | base | Padrino Store (PS5). |
| `evox` | base | evoX-CoreOS APPS (PS4). |
| `homebrew` | base | Prospero Store (homebrew). |
| `ps3` | base | PS3 Store. |
| `nps-ps3-games` | nopaystation | NoPayStation PS3 · Jeux. |
| `nps-ps3-dlc` | nopaystation | NoPayStation PS3 · DLC. |
| `nps-psv-games` | nopaystation | NoPayStation PS Vita · Jeux. |
| `nps-psv-dlc` | nopaystation | NoPayStation PS Vita · DLC. |
| `nps-psv-updates` | nopaystation | NoPayStation PS Vita · Mises à jour. |
| `nps-psp-games` | nopaystation | NoPayStation PSP · Jeux. |
| `nps-psp-dlc` | nopaystation | NoPayStation PSP · DLC. |
| `nps-psp-updates` | nopaystation | NoPayStation PSP · Mises à jour. |
| `nps-psx-games` | nopaystation | NoPayStation PS1 · Jeux. |
| `nps-psm-games` | nopaystation | NoPayStation PS Mobile · Jeux. |

De nouvelles valeurs peuvent apparaître plus tard (nouvelle plateforme ou nouvelle
source). Une app doit accepter une valeur inconnue sans planter.

### 4.5 Jaquette par défaut

Quand aucune jaquette n'existe, `icon` vaut :

```
https://images.unsplash.com/photo-1550745165-9bc0b252726f?q=80&w=400&auto=format&fit=crop
```

Une app peut comparer `icon` à cette URL (ou tester si `iconSource` est absent) pour
afficher sa propre image de remplacement.

---

## 5. Exemples

### 5.1 Entrée du catalogue principal (PS5)

```json
{
  "id": "blackbox-PPSA05132-0-sifu",
  "titleId": "PPSA05132",
  "title": "Sifu",
  "normalizedTitle": "Sifu",
  "category": "PS5",
  "catalogSource": "blackbox",
  "catalogSourceName": "BlackBox Catalog",
  "version": "v1.00",
  "size": "Inconnu",
  "sizeBytes": 0,
  "releaseDate": "2022-02-08",
  "rating": 4.06,
  "metacritic": 79,
  "genres": ["Action", "Fighting"],
  "icon": "https://cdn.prosperopatches.com/titles/PPSA05132_.../icon0.webp",
  "banner": "https://media.rawg.io/media/games/3a9/....jpg",
  "description": "Is one life enough to have Kung Fu? ...",
  "links": [
    {
      "name": "Mirror",
      "url": "https://archive.org/download/ppsa-05132-sifu/PPSA05132%20sifu.ffpfsc",
      "type": "Base Game"
    }
  ],
  "hasUpdates": false,
  "developers": ["Sloclap"],
  "publishers": ["Microids", "Kepler Interactive"],
  "playtime": 3,
  "tags": ["Singleplayer", "Third Person"],
  "screenshots": ["https://media.rawg.io/media/screenshots/....jpg"],
  "enrichedAt": "2026-12-29T22:06:40.324Z",
  "esrb": "Teen"
}
```

### 5.2 Entrée NoPayStation (jeu PS3)

```json
{
  "id": "nps-ps3-games-NPEB00113-1-callofdutyclassicfrenchversion",
  "titleId": "NPEB00113",
  "npsType": "Jeu",
  "rap": "1763B2473C1553028847437992400021",
  "title": "Call of Duty Classic French Version",
  "normalizedTitle": "Call of Duty Classic French Version",
  "category": "PS3",
  "catalogSource": "nps-ps3-games",
  "catalogSourceName": "NoPayStation PS3 · Jeux",
  "version": "v1.00",
  "size": "942 MB",
  "sizeBytes": 987927856,
  "releaseDate": "2018-02-17",
  "genres": ["Jeu"],
  "icon": "https://raw.githubusercontent.com/PS3-Pro/PSN-Content/master/resources/database/covers/uncompressed/NPEB00113.JPG",
  "iconSource": "ps3-cover",
  "description": "Jeu PS3 NoPayStation (EU).",
  "links": [
    {
      "name": "Call of Duty Classic French Version (EU)",
      "url": "http://zeus.dl.playstation.net/cdn/EP0002/NPEB00113_00/....pkg",
      "type": "Base Game",
      "size": "942 MB"
    }
  ],
  "hasUpdates": false
}
```

### 5.3 Entrée NoPayStation (mise à jour PS Vita)

```json
{
  "id": "nps-psv-updates-PCSA00001-0-modnationracersroadtrip",
  "titleId": "PCSA00001",
  "npsType": "Mise à jour",
  "title": "ModNation Racers: Road Trip",
  "normalizedTitle": "ModNation Racers: Road Trip",
  "category": "PSV",
  "catalogSource": "nps-psv-updates",
  "catalogSourceName": "NoPayStation PSV · Mises à jour",
  "version": "v1.01",
  "size": "82.6 MB",
  "sizeBytes": 86576176,
  "genres": ["Mise à jour"],
  "icon": "https://thumbnails.libretro.com/Sony%20-%20PlayStation%20Vita/Named_Boxarts/....png",
  "iconSource": "libretro",
  "description": "Mise à jour PSV NoPayStation (US).",
  "links": [
    {
      "name": "ModNation Racers: Road Trip (US)",
      "url": "http://gs.ww.np.dl.playstation.net/ppkg/np/PCSA00001/....pkg",
      "type": "Update",
      "size": "82.6 MB",
      "version": "v1.01"
    }
  ],
  "hasUpdates": true
}
```

---

## 6. Conseils de lecture pour l'application

- **Charger tout** : parsing de `catalog_full.json` (48 Mo) ou décompression de
  `catalog_full.json.gz` (8,4 Mo) puis `JSON.parse` de `entries`.
- **Charger par partie** : utiliser `index.json` → `files[]` et lire seulement les
  fichiers `catalogs/` voulus. Chaque fichier est un tableau d'entrées indépendant.
- **Recherche** : comparer sur `title` et `normalizedTitle` (mettre en minuscules,
  retirer accents/ponctuation si besoin). Filtrer par `category`, `catalogSource`,
  `npsType`, `genres`.
- **Groupes de jeu** : regrouper par `titleId` pour associer un jeu à ses DLC et mises à
  jour.
- **Actualisation** : relire `index.json` de temps en temps et comparer `generatedAt`.
- **Champs optionnels** : toujours prévoir une valeur par défaut (`links: []`,
  `genres: []`, `screenshots: []`, `description: ""`).
- **Images** : ce sont des URL externes. Prévoir un cache local et une image de repli
  (notamment pour l'URL par défaut de la section 4.5).
- **Nouveaux champs** : ignorer les champs inconnus ; la version du schéma
  (`schemaVersion`) sera augmentée si un changement cassant survient.
