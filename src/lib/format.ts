const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
const dateFmt = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });
const timeFmt = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

export function relativeTime(ms: number | null | undefined): string {
  if (!ms) return "";
  const diff = ms - Date.now();
  const abs = Math.abs(diff);
  const minute = 60_000;
  const hour = 60 * minute;
  const day = 24 * hour;
  if (abs < minute) return "just now";
  if (abs < hour) return rtf.format(Math.round(diff / minute), "minute");
  if (abs < day) return rtf.format(Math.round(diff / hour), "hour");
  if (abs < 7 * day) return rtf.format(Math.round(diff / day), "day");
  return dateFmt.format(ms);
}

export function shortDate(ms: number | null | undefined): string {
  return ms ? dateFmt.format(ms) : "";
}

export function clockTime(ms: number): string {
  return timeFmt.format(ms);
}

/** "Today", "Yesterday" or a date, for grouping lists by day. */
export function dayLabel(ms: number): string {
  const d = new Date(ms);
  const today = new Date();
  const startOf = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((startOf(today) - startOf(d)) / 86_400_000);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 7) return new Intl.DateTimeFormat(undefined, { weekday: "long" }).format(d);
  return dateFmt.format(d);
}

export function bytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v >= 100 ? 0 : 1)} ${units[i]}`;
}

export function compact(n: number | null | undefined): string {
  if (n == null) return "";
  return new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 }).format(n);
}

export const STATUS_LABEL: Record<string, string> = {
  ongoing: "Ongoing",
  completed: "Completed",
  hiatus: "On hiatus",
  cancelled: "Cancelled",
  unknown: "Status unknown",
  RELEASING: "Releasing",
  FINISHED: "Finished",
  HIATUS: "On hiatus",
  CANCELLED: "Cancelled",
  NOT_YET_RELEASED: "Not yet released",
};

export const FORMAT_LABEL: Record<string, string> = {
  MANGA: "Manga",
  ONE_SHOT: "One-shot",
  NOVEL: "Light novel",
};

export const COUNTRY_LABEL: Record<string, string> = {
  JP: "Manga",
  KR: "Manhwa",
  CN: "Manhua",
  TW: "Manhua",
};
