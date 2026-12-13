// Types mirroring the Rust structs serialized by the backend (camelCase).

export type SourceKind = "remote" | "local" | "metadata";

export interface Opt {
  value: string;
  label: string;
  group?: string;
}

export type SettingDef =
  | { type: "toggle"; key: string; label: string; description: string; default: boolean }
  | { type: "select"; key: string; label: string; description: string; options: Opt[]; default: string }
  | { type: "multiSelect"; key: string; label: string; description: string; options: Opt[]; default: string[] }
  | { type: "folderList"; key: string; label: string; description: string };

export type FilterDef =
  | { type: "sort"; id: string; label: string; options: Opt[]; default: string }
  | { type: "select"; id: string; label: string; options: Opt[]; default: string }
  | { type: "multi"; id: string; label: string; options: Opt[]; default: string[] }
  | { type: "triState"; id: string; label: string; options: Opt[] };

export type FilterValues = Record<string, unknown>;

export interface HealthReport {
  status: "ok" | "degraded" | "down";
  latencyMs: number | null;
  message: string;
  checkedAt: number;
}

export interface Language {
  code: string;
  name: string;
}

export interface SourceView {
  id: string;
  name: string;
  description: string;
  version: string;
  kind: SourceKind;
  website: string | null;
  languages: Language[];
  defaultLanguages: string[];
  supportsPopular: boolean;
  supportsLatest: boolean;
  supportsSearch: boolean;
  allowsDownloads: boolean;
  mayContainNsfw: boolean;
  rateLimit: string;
  settings: SettingDef[];
  enabledByDefault: boolean;
  enabled: boolean;
  config: Record<string, unknown>;
  health: HealthReport | null;
}

export type Listing = "popular" | "latest" | "search";

export interface BrowseItem {
  id: number;
  sourceId: string;
  key: string;
  title: string;
  coverUrl: string | null;
  inLibrary: boolean;
  status: string;
}

export interface BrowseResult {
  items: BrowseItem[];
  hasNext: boolean;
}

export interface ExternalLink {
  name: string;
  url: string;
  kind: "official" | "store" | "tracker" | "raw" | "info";
}

export interface Manga {
  id: number;
  sourceId: string;
  key: string;
  title: string;
  coverUrl: string | null;
  altTitles: string[];
  description: string | null;
  authors: string[];
  artists: string[];
  genres: string[];
  status: string;
  url: string | null;
  contentRating: string | null;
  links: ExternalLink[];
  anilistId: number | null;
  year: number | null;
  originalLanguage: string | null;
  inLibrary: boolean;
  addedAt: number | null;
  lastReadAt: number | null;
  detailsFetchedAt: number | null;
  chaptersFetchedAt: number | null;
  readerSettings: Partial<ReaderSettings> | null;
  categories: number[];
}

export interface Chapter {
  id: number;
  mangaId: number;
  key: string;
  name: string;
  number: number | null;
  volume: string | null;
  title: string | null;
  scanlator: string | null;
  language: string | null;
  uploadedAt: number | null;
  pageCount: number | null;
  externalUrl: string | null;
  read: boolean;
  bookmark: boolean;
  lastPage: number;
  sourceOrder: number;
  fetchedAt: number;
  isNew: boolean;
  downloadStatus: DownloadStatus | null;
  downloadProgress: number | null;
  downloadTotal: number | null;
}

export interface LibraryItem {
  id: number;
  sourceId: string;
  title: string;
  coverUrl: string | null;
  status: string;
  authors: string[];
  addedAt: number | null;
  lastReadAt: number | null;
  unread: number;
  total: number;
  downloaded: number;
  newCount: number;
  latestUpload: number | null;
  chaptersFetchedAt: number | null;
  categories: number[];
}

export interface Category {
  id: number;
  name: string;
  sort: number;
  count: number;
}

export interface HistoryEntry {
  chapterId: number;
  mangaId: number;
  readAt: number;
  page: number;
  pageCount: number;
  chapterName: string;
  chapterNumber: number | null;
  chapterRead: boolean;
  mangaTitle: string;
  coverUrl: string | null;
  sourceId: string;
}

export interface ContinueItem {
  mangaId: number;
  mangaTitle: string;
  coverUrl: string | null;
  sourceId: string;
  chapterId: number;
  chapterName: string;
  page: number;
  pageCount: number;
  readAt: number;
  upNext: boolean;
  unread: number;
}

export interface UpdateEntry {
  chapterId: number;
  mangaId: number;
  chapterName: string;
  scanlator: string | null;
  fetchedAt: number;
  uploadedAt: number | null;
  read: boolean;
  isNew: boolean;
  lastPage: number;
  mangaTitle: string;
  coverUrl: string | null;
  sourceId: string;
  downloadStatus: DownloadStatus | null;
}

export type DownloadStatus = "queued" | "downloading" | "done" | "error" | "paused";

export interface DownloadRow {
  id: number;
  chapterId: number;
  mangaId: number;
  status: DownloadStatus;
  progress: number;
  total: number;
  error: string | null;
  path: string | null;
  createdAt: number;
  completedAt: number | null;
  chapterName: string;
  mangaTitle: string;
  coverUrl: string | null;
  sourceId: string;
}

export interface DownloadEvent {
  chapterId: number;
  mangaId: number;
  status: DownloadStatus | "cancelled";
  progress: number;
  total: number;
  error: string | null;
}

export interface LibraryUpdateEvent {
  running: boolean;
  current: number;
  total: number;
  title: string | null;
  newChapters: number;
  updatedTitles: string[];
  errors: string[];
}

export interface ReaderChapter {
  chapter: Chapter;
  manga: Manga;
  pageCount: number;
  revision: number;
  downloaded: boolean;
  prevId: number | null;
  nextId: number | null;
}

export interface AniCard {
  id: number;
  title: string;
  romaji: string | null;
  english: string | null;
  native: string | null;
  cover: string | null;
  color: string | null;
  banner: string | null;
  score: number | null;
  popularity: number | null;
  format: string | null;
  status: string | null;
  country: string | null;
  genres: string[];
  chapters: number | null;
  year: number | null;
}

export interface AniMedia extends AniCard {
  synonyms: string[];
  description: string | null;
  tags: string[];
  volumes: number | null;
  favourites: number | null;
  siteUrl: string;
  authors: string[];
  artists: string[];
  externalLinks: ExternalLink[];
  recommendations: AniCard[];
}

export interface AniPage {
  items: AniCard[];
  hasNext: boolean;
}

export interface ImportResult {
  mangaIds: number[];
  files: number;
  skipped: number;
}

export interface StorageInfo {
  imageCacheBytes: number;
  downloadsBytes: number;
  downloadsDir: string;
  localFolders: string[];
  dataDir: string;
  cacheDir: string;
  version: string;
}

export interface Overview {
  library: number;
  unread: number;
  chaptersRead: number;
  downloads: number;
}

export interface UpdateStatus {
  running: boolean;
  lastUpdate: number | null;
}

// ---------------------------------------------------------------------------
// Settings (owned by the frontend, stored by the backend as one JSON blob)
// ---------------------------------------------------------------------------

export type ThemeId = "sumi" | "yoru" | "washi" | "sakura" | "matcha" | "aizome";
export type ReadingMode = "rtl" | "ltr" | "vertical";
export type PageLayout = "single" | "double" | "auto";
export type FitMode = "contain" | "width" | "height" | "original";
export type ReaderBackground = "black" | "gray" | "white" | "theme";

export interface ReaderSettings {
  mode: ReadingMode;
  layout: PageLayout;
  fit: FitMode;
  zoom: number;
  brightness: number;
  background: ReaderBackground;
  preload: number;
  tapZones: boolean;
  wheelPaging: boolean;
  coverAlone: boolean;
  showPageNumber: boolean;
  verticalGap: number;
  verticalWidth: number;
  autoVerticalForStrips: boolean;
}

export interface AppSettings {
  theme: ThemeId;
  accent: string | null;
  sidebarCollapsed: boolean;
  cardSize: number;
  libraryShowUnread: boolean;
  libraryShowDownloaded: boolean;
  librarySort: "title" | "lastRead" | "added" | "unread" | "latestUpload";
  librarySortDesc: boolean;
  libraryFilter: "all" | "unread" | "downloaded" | "ongoing" | "completed";
  reader: ReaderSettings;
  imageCacheMb: number;
  downloadDir: string | null;
  autoUpdateHours: number;
  updateOnlyOngoing: boolean;
  autoDownloadNew: boolean;
  homeShowCharts: boolean;
}
