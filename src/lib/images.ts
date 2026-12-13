// URLs for the backend's `yomu` protocol. WebView2 exposes custom schemes as
// http://<scheme>.localhost; other platforms use <scheme>://localhost.
const isWindows = navigator.userAgent.includes("Windows");
export const PROTOCOL_BASE = isWindows ? "http://yomu.localhost" : "yomu://localhost";

/** Cover or other image from a source. `width` asks for a thumbnail (local files only). */
export function coverUrl(sourceId: string, url: string | null | undefined, width?: number): string | null {
  if (!url) return null;
  const params = new URLSearchParams({ s: sourceId, u: url });
  if (width && sourceId === "local") params.set("w", String(width));
  return `${PROTOCOL_BASE}/img?${params.toString()}`;
}

export function anilistImage(url: string | null | undefined): string | null {
  if (!url) return null;
  return `${PROTOCOL_BASE}/img?${new URLSearchParams({ s: "anilist", u: url }).toString()}`;
}

/** Reader page. `revision` changes when the page list is fetched again. */
export function pageUrl(chapterId: number, index: number, revision: number): string {
  return `${PROTOCOL_BASE}/page/${chapterId}/${index}?r=${revision}`;
}
