# Export complet — evoX CoreOS Pegasus Store

Ce dossier contient l'export de la base complète du site. Il sert à une application
externe (Fedora, mobile, navigateur de la PS5, etc.) pour lire tout le catalogue sans
passer par l'interface du site.

Les fichiers JSON de ce dossier sont **régénérés et publiés automatiquement** par le
workflow GitHub Actions (`.github/workflows/deploy.yml`) à chaque mise à jour du site,
juste après le déploiement de GitHub Pages. Ne pas les modifier à la main : ils sont
écrasés au prochain passage du workflow.

Seuls `README.md` et `STRUCTURE.md` sont rédigés à la main.

## Contenu du dossier

| Fichier | Rôle |
| --- | --- |
| `index.json` | Point d'entrée : version, date, compteurs, liste de tous les fichiers, catégories. |
| `catalog_full.json` | Export complet non compressé : un seul objet JSON avec **toutes** les entrées. |
| `catalog_full.json.gz` | Même export complet, compressé en gzip (plus léger à télécharger). |
| `catalogs/base-<plateforme>.json` | Catalogue principal du site, découpé par plateforme (`ps5`, `ps4`, `ps3`, `homebrew`). |
| `catalogs/nps-<plateforme>-<type>.json` | NoPayStation, un fichier par plateforme et par type (`games`, `dlc`, `updates`). |
| `STRUCTURE.md` | Structure détaillée des fichiers et description de tous les champs. |

Fichiers NoPayStation générés :

- `nps-ps3-games.json`, `nps-ps3-dlc.json`
- `nps-psv-games.json`, `nps-psv-dlc.json`, `nps-psv-updates.json`
- `nps-psp-games.json`, `nps-psp-dlc.json`, `nps-psp-updates.json`
- `nps-psx-games.json`
- `nps-psm-games.json`

Un fichier de liste est toujours un **tableau JSON** d'entrées (`[...]`), avec la même
structure d'entrée que `catalog_full.json`.

## Comment récupérer les fichiers

Deux possibilités :

1. **Depôt Git** : cloner ou télécharger le dépôt, puis lire le dossier `export/`.
2. **URL directe (raw GitHub)** :
   `https://raw.githubusercontent.com/nexgen999/evoX-CoreOS_Pegasus-Store/main/export/index.json`
   puis remplacer `index.json` par le chemin d'un fichier de `index.json` (champ `path`).

## Comment lire l'export dans une application

1. Charger `index.json` : il donne `schemaVersion`, `generatedAt` et la liste `files`.
2. Pour tout charger d'un coup : lire `catalog_full.json` (ou le décompresser depuis
   `catalog_full.json.gz`), puis parcourir `entries`.
3. Pour un chargement plus léger (mobile, démarrage rapide) : ne charger que les fichiers
   de `catalogs/` nécessaires, à partir des compteurs de `index.json`.
4. Chaque entrée contient les infos du jeu, les liens (`links`) et la jaquette (`icon`).

Exemple de lecture de `index.json` (Node.js) :

```js
const index = await (await fetch(URL_INDEX)).json();
// index.files : [{ path, kind, group, platform, type, label, count, bytes }]
const ps3 = await (await fetch(BASE_URL + 'export/catalogs/nps-ps3-games.json')).json();
```

## Points importants

- **Taille** : `catalog_full.json` fait environ 48 Mo (environ 8,4 Mo compressé en gzip).
  Utiliser la version `.gz` ou les fichiers de `catalogs/` sur mobile.
- **Images** : `icon`, `banner` et `screenshots` sont des **URL** distantes (jaquettes
  PSN-Content, Libretro, ScreenScraper, SteamGridDB, PROSPEROPatches, RAWG, etc.). Une
  application hors ligne doit les télécharger et les mettre en cache elle-même.
- **Jaquette par défaut** : certains jeux n'ont pas encore de jaquette dédiée. Leur champ
  `icon` vaut `https://images.unsplash.com/photo-1550745165-9bc0b252726f?q=80&w=400&auto=format&fit=crop`.
  Une app peut afficher sa propre image de remplacement dans ce cas.
- **Liens** : le champ `links` contient des URL de téléchargement (PKG, mirrors) ou de
  fiches. L'application n'héberge aucun fichier ; elle affiche seulement les liens.
- **Mises à jour** : l'export suit les mises à jour du site (workflow poussé sur `main`).
  Le champ `generatedAt` de `index.json` et de `catalog_full.json` donne la date de
  génération.
- **Droits** : les noms, jaquettes et marques appartiennent à leurs propriétaires. Cet
  export reprend des métadonnées publiques et des liens.

La structure complète, avec le détail de chaque champ et les valeurs possibles, est dans
[`STRUCTURE.md`](STRUCTURE.md).
