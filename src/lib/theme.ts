import type { ThemeId } from "./types";

export interface ThemeMeta {
  id: ThemeId;
  name: string;
  kanji: string;
  note: string;
  swatch: [string, string, string, string]; // bg, panel, text, accent
}

export const THEMES: ThemeMeta[] = [
  { id: "sumi", name: "Sumi", kanji: "墨", note: "Ink-blue dark", swatch: ["#13151b", "#222632", "#ebe8e2", "#2fa9b8"] },
  { id: "yoru", name: "Yoru", kanji: "夜", note: "True black for OLED", swatch: ["#000000", "#111113", "#e9e7e2", "#5b8def"] },
  { id: "washi", name: "Washi", kanji: "和紙", note: "Paper light", swatch: ["#e9e9e7", "#ffffff", "#1b1d22", "#17808e"] },
  { id: "sakura", name: "Sakura", kanji: "桜", note: "Blossom light", swatch: ["#f1e6ea", "#ffffff", "#2b1f25", "#c4466e"] },
  { id: "matcha", name: "Matcha", kanji: "抹茶", note: "Tea-green dark", swatch: ["#111511", "#1f261f", "#e6eadf", "#a3c46a"] },
  { id: "aizome", name: "Aizome", kanji: "藍染", note: "Indigo and gold", swatch: ["#0d1322", "#1a243d", "#e8e9f0", "#e2b04a"] },
];

/** Traditional Japanese colour names for accent presets. */
export const ACCENTS: { name: string; kanji: string; hex: string }[] = [
  { name: "Asagi", kanji: "浅葱", hex: "#2fa9b8" },
  { name: "Shu", kanji: "朱", hex: "#e5583f" },
  { name: "Kin", kanji: "金", hex: "#d9a441" },
  { name: "Sakura", kanji: "桜", hex: "#e27d9a" },
  { name: "Wakatake", kanji: "若竹", hex: "#5fb98d" },
  { name: "Fuji", kanji: "藤", hex: "#9a86d6" },
  { name: "Ruri", kanji: "瑠璃", hex: "#4f7fe6" },
];

function luminance(hex: string): number {
  const m = hex.replace("#", "").match(/.{2}/g);
  if (!m) return 0;
  const [r, g, b] = m.map((x) => {
    const c = parseInt(x, 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function applyTheme(theme: ThemeId, accent: string | null) {
  const root = document.documentElement;
  root.dataset.theme = theme;
  const resolved = accent ?? THEMES.find((t) => t.id === theme)?.swatch[3] ?? "#2fa9b8";
  if (accent) root.style.setProperty("--accent", accent);
  else root.style.removeProperty("--accent");
  // Dark or light text on accent-coloured surfaces, whichever reads better.
  root.style.setProperty("--accent-ink", luminance(resolved) > 0.32 ? "#0b0d12" : "#ffffff");
}
