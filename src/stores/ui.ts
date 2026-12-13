import { create } from "zustand";
import type { LibraryUpdateEvent } from "../lib/types";

export interface Toast {
  id: number;
  message: string;
  tone: "info" | "success" | "error";
  action?: { label: string; run: () => void };
}

interface UiState {
  toasts: Toast[];
  libraryUpdate: LibraryUpdateEvent | null;
  activeDownloads: number;
  pushToast: (t: Omit<Toast, "id">, ms?: number) => void;
  dismissToast: (id: number) => void;
  setLibraryUpdate: (e: LibraryUpdateEvent | null) => void;
  setActiveDownloads: (n: number) => void;
}

let nextId = 1;

export const useUi = create<UiState>((set, get) => ({
  toasts: [],
  libraryUpdate: null,
  activeDownloads: 0,
  pushToast: (t, ms = 4200) => {
    const id = nextId++;
    set({ toasts: [...get().toasts.slice(-3), { ...t, id }] });
    setTimeout(() => get().dismissToast(id), ms);
  },
  dismissToast: (id) => set({ toasts: get().toasts.filter((t) => t.id !== id) }),
  setLibraryUpdate: (e) => set({ libraryUpdate: e }),
  setActiveDownloads: (n) => set({ activeDownloads: n }),
}));

export const toast = {
  info: (message: string, action?: Toast["action"]) => useUi.getState().pushToast({ message, tone: "info", action }),
  success: (message: string, action?: Toast["action"]) => useUi.getState().pushToast({ message, tone: "success", action }),
  error: (message: string) => useUi.getState().pushToast({ message, tone: "error" }, 6500),
};
