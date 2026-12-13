import { invoke } from "@tauri-apps/api/core";
import type {
  AniMedia,
  AniPage,
  BrowseResult,
  Category,
  Chapter,
  ContinueItem,
  DownloadRow,
  FilterDef,
  FilterValues,
  HealthReport,
  HistoryEntry,
  ImportResult,
  LibraryItem,
  Listing,
  Manga,
  Overview,
  ReaderChapter,
  ReaderSettings,
  SourceView,
  StorageInfo,
  UpdateEntry,
  UpdateStatus,
} from "./types";

/** Errors from the backend arrive as plain strings. */
export function errorMessage(e: unknown): string {
  if (typeof e === "string") return e;
  if (e instanceof Error) return e.message;
  return "Something went wrong";
}

export const api = {
  // Sources
  listSources: () => invoke<SourceView[]>("list_sources"),
  setSourceEnabled: (id: string, enabled: boolean) => invoke<void>("set_source_enabled", { id, enabled }),
  setSourceConfig: (id: string, config: Record<string, unknown>) => invoke<void>("set_source_config", { id, config }),
  checkSourceHealth: (id: string) => invoke<HealthReport>("check_source_health", { id }),
  sourceFilters: (id: string) => invoke<FilterDef[]>("source_filters", { id }),
  browse: (sourceId: string, listing: Listing, page: number, query?: string, filters?: FilterValues) =>
    invoke<BrowseResult>("browse", { sourceId, listing, page, query: query ?? null, filters: filters ?? null }),

  // Manga
  getManga: (id: number, refresh = false) => invoke<Manga>("get_manga", { id, refresh }),
  getChapters: (id: number, refresh = false) => invoke<Chapter[]>("get_chapters", { id, refresh }),
  setInLibrary: (id: number, inLibrary: boolean) => invoke<void>("set_in_library", { id, inLibrary }),
  setMangaCategories: (mangaIds: number[], categoryIds: number[]) =>
    invoke<void>("set_manga_categories", { mangaIds, categoryIds }),
  setMangaReaderSettings: (id: number, settings: Partial<ReaderSettings> | null) =>
    invoke<void>("set_manga_reader_settings", { id, settings }),
  markChaptersRead: (ids: number[], read: boolean) => invoke<void>("mark_chapters_read", { ids, read }),
  markPreviousRead: (chapterId: number) => invoke<void>("mark_previous_read", { chapterId }),
  setChaptersBookmark: (ids: number[], bookmark: boolean) => invoke<void>("set_chapters_bookmark", { ids, bookmark }),
  clearNewChapters: (mangaId: number | null) => invoke<void>("clear_new_chapters", { mangaId }),
  anilistForManga: (id: number) => invoke<AniMedia | null>("anilist_for_manga", { id }),
  migrateManga: (fromId: number, toSourceId: string, toKey: string, keepOld: boolean) =>
    invoke<number>("migrate_manga", { fromId, toSourceId, toKey, keepOld }),

  // Library
  getLibrary: () => invoke<LibraryItem[]>("get_library"),
  listCategories: () => invoke<Category[]>("list_categories"),
  createCategory: (name: string) => invoke<number>("create_category", { name }),
  renameCategory: (id: number, name: string) => invoke<void>("rename_category", { id, name }),
  deleteCategory: (id: number) => invoke<void>("delete_category", { id }),
  reorderCategories: (ids: number[]) => invoke<void>("reorder_categories", { ids }),
  updateLibrary: (categoryId: number | null = null) => invoke<void>("update_library", { categoryId }),
  libraryUpdateStatus: () => invoke<UpdateStatus>("library_update_status"),
  getUpdates: (limit = 200) => invoke<UpdateEntry[]>("get_updates", { limit }),
  overview: () => invoke<Overview>("overview"),

  // Reader
  getReaderChapter: (chapterId: number) => invoke<ReaderChapter>("get_reader_chapter", { chapterId }),
  saveProgress: (chapterId: number, page: number, pageCount: number, finished: boolean) =>
    invoke<void>("save_progress", { chapterId, page, pageCount, finished }),

  // History
  getHistory: (limit: number, offset: number, query?: string) =>
    invoke<HistoryEntry[]>("get_history", { limit, offset, query: query ?? null }),
  removeHistory: (mangaId: number) => invoke<void>("remove_history", { mangaId }),
  clearHistory: () => invoke<void>("clear_history"),
  continueReading: (limit = 12) => invoke<ContinueItem[]>("continue_reading", { limit }),

  // AniList
  anilistDiscover: (args: { sort?: string; page?: number; search?: string; genre?: string; country?: string; status?: string }) =>
    invoke<AniPage>("anilist_discover", { args }),
  anilistMedia: (id: number) => invoke<AniMedia>("anilist_media", { id }),

  // Downloads
  enqueueDownloads: (chapterIds: number[]) => invoke<number>("enqueue_downloads", { chapterIds }),
  getDownloads: () => invoke<DownloadRow[]>("get_downloads"),
  deleteDownloads: (chapterIds: number[]) => invoke<void>("delete_downloads", { chapterIds }),
  retryDownloads: (chapterIds: number[]) => invoke<void>("retry_downloads", { chapterIds }),
  setDownloadsPaused: (paused: boolean) => invoke<void>("set_downloads_paused", { paused }),
  downloadsPaused: () => invoke<boolean>("downloads_paused"),

  // Local
  importLocal: (paths: string[], seriesName: string | null) => invoke<ImportResult>("import_local", { paths, seriesName }),

  // Settings & storage
  getAppSettings: () => invoke<Record<string, unknown>>("get_app_settings"),
  setAppSettings: (settings: Record<string, unknown>) => invoke<void>("set_app_settings", { settings }),
  storageInfo: () => invoke<StorageInfo>("storage_info"),
  clearImageCache: () => invoke<void>("clear_image_cache"),
  openFolder: (kind: "downloads" | "local" | "data" | "logs") => invoke<void>("open_folder", { kind }),
};
