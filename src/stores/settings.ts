import { create } from "zustand";
import { api } from "../lib/api";
import { applyTheme } from "../lib/theme";
import type { AppSettings, ReaderSettings } from "../lib/types";

export const DEFAULT_READER: ReaderSettings = {
  mode: "rtl",
  layout: "auto",
  fit: "contain",
  zoom: 1,
  brightness: 100,
  background: "black",
  preload: 4,
  tapZones: true,
  wheelPaging: true,
  coverAlone: true,
  showPageNumber: true,
  verticalGap: 0,
  verticalWidth: 760,
  autoVerticalForStrips: true,
};

export const DEFAULT_SETTINGS: AppSettings = {
  theme: "sumi",
  accent: null,
  sidebarCollapsed: false,
  cardSize: 168,
  libraryShowUnread: true,
  libraryShowDownloaded: true,
  librarySort: "lastRead",
  librarySortDesc: true,
  libraryFilter: "all",
  reader: DEFAULT_READER,
  imageCacheMb: 1024,
  downloadDir: null,
  autoUpdateHours: 12,
  updateOnlyOngoing: false,
  autoDownloadNew: false,
  homeShowCharts: true,
};

interface SettingsState {
  settings: AppSettings;
  loaded: boolean;
  load: () => Promise<void>;
  update: (patch: Partial<AppSettings>) => void;
  updateReader: (patch: Partial<ReaderSettings>) => void;
}

let saveTimer: ReturnType<typeof setTimeout> | undefined;
function persist(s: AppSettings) {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    api.setAppSettings(s as unknown as Record<string, unknown>).catch((e) => console.error("saving settings failed", e));
  }, 300);
}

export const useSettings = create<SettingsState>((set, get) => ({
  settings: DEFAULT_SETTINGS,
  loaded: false,
  load: async () => {
    try {
      const raw = (await api.getAppSettings()) as Partial<AppSettings>;
      const settings: AppSettings = {
        ...DEFAULT_SETTINGS,
        ...raw,
        reader: { ...DEFAULT_READER, ...(raw.reader ?? {}) },
      };
      applyTheme(settings.theme, settings.accent);
      set({ settings, loaded: true });
    } catch (e) {
      console.error("loading settings failed", e);
      applyTheme(DEFAULT_SETTINGS.theme, null);
      set({ loaded: true });
    }
  },
  update: (patch) => {
    const settings = { ...get().settings, ...patch };
    if ("theme" in patch || "accent" in patch) applyTheme(settings.theme, settings.accent);
    set({ settings });
    persist(settings);
  },
  updateReader: (patch) => {
    const settings = { ...get().settings, reader: { ...get().settings.reader, ...patch } };
    set({ settings });
    persist(settings);
  },
}));
