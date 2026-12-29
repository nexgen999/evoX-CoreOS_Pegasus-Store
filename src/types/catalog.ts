export interface DownloadLink {
  name: string;
  url: string;
  type: 'Base Game' | 'Update' | 'DLC' | 'Backport' | 'Homebrew' | 'Fichier';
  size?: string;
  version?: string;
}

export interface NormalizedGame {
  id: string; // Unique internal ID
  titleId: string; // e.g., PPSA01234, CUSA01234, or N/A
  rap?: string; // Clé RAP NoPayStation (PS3/PSP)
  title: string;
  normalizedTitle: string;
  category: string; // PS5, PS4, PS3, PSV, PSP, PSX, PSM, Homebrew, Tool, App
  catalogSource: string; // blackbox, pippo, dlps, pfs, superpsx, padrino, ps3, nps, evox, homebrew, custom
  catalogSourceName: string;
  version: string;
  size: string;
  sizeBytes: number;
  releaseDate?: string;
  rating?: number; // 0 to 5 (from RAWG)
  metacritic?: number; // 0 to 100
  metacriticUrl?: string;
  genres: string[];
  tags?: string[];
  developers?: string[];
  publishers?: string[];
  esrb?: string;
  playtime?: number; // in hours
  website?: string;
  redditUrl?: string;
  trailerUrl?: string;
  icon: string; // Cover poster
  banner?: string; // High-res background image
  screenshots?: string[];
  description: string;
  links: DownloadLink[];
  rawgId?: number;
  rawgSlug?: string;
  enrichedAt?: string;
  hasUpdates?: boolean;
}

export interface CatalogSourceConfig {
  id: string;
  name: string;
  shortName?: string; // Libellé court pour les sous-catégories (ex. "Jeux", "DLC")
  group?: string; // Regroupement dans le menu et la page d'accueil (ex. "NoPayStation")
  subGroup?: string; // Sous-groupe (ex. "PS3", "PS Vita")
  iconName: string;
  urls: string[];
  description?: string;
  enabled: boolean;
  isCustom?: boolean;
  lazyFile?: string; // fichier JSON chargé seulement à la demande
  itemCount?: number; // nombre de fiches annoncé avant chargement
  isGameCatalog: boolean; // TRUE for game catalogs (PS5/PS4/PS3) - FALSE for Homebrew/evoX
}

export interface RAWGSearchResult {
  id: number;
  slug: string;
  name: string;
  released?: string;
  background_image?: string;
  rating?: number;
  metacritic?: number;
  genres?: { id: number; name: string; slug: string }[];
  short_screenshots?: { id: number; image: string }[];
  description_raw?: string;
}

export interface UserSyncState {
  favorites: string[];
  customCatalogs: CatalogSourceConfig[];
  rawgToken?: string;
  lastSyncDate: string;
  detailMode: 'page' | 'popup';
  defaultViewMode: 'grid' | 'cards' | 'list' | 'table';
}

export type ViewMode = 'grid' | 'cards' | 'list' | 'table';
export type DetailMode = 'page' | 'popup';
export type NavTab = 'discover' | 'browse' | 'updates';
