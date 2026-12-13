import { useQuery, useQueryClient } from "@tanstack/react-query";
import { open } from "@tauri-apps/plugin-dialog";
import clsx from "clsx";
import { Check, FolderOpen, Pipette, RotateCcw } from "lucide-react";
import { useState, type ReactNode } from "react";
import { ManageCategoriesDialog } from "../components/CategoryDialogs";
import { openExternal } from "../components/ExternalLinks";
import { Seal } from "../components/Layout";
import { Button, ConfirmDialog, IconButton, PageHeader, Segmented, Select, Switch } from "../components/ui";
import { api, errorMessage } from "../lib/api";
import { bytes, relativeTime } from "../lib/format";
import { ACCENTS, THEMES } from "../lib/theme";
import { DEFAULT_READER, useSettings } from "../stores/settings";
import { toast } from "../stores/ui";

const SECTIONS = [
  { id: "appearance", label: "Appearance" },
  { id: "reader", label: "Reader" },
  { id: "library", label: "Library" },
  { id: "storage", label: "Downloads and storage" },
  { id: "shortcuts", label: "Keyboard shortcuts" },
  { id: "about", label: "About" },
];

export default function Settings() {
  return (
    <div className="pb-20">
      <PageHeader title="Settings" />
      <div className="flex gap-10 px-8">
        <nav className="sticky top-6 hidden w-48 shrink-0 self-start lg:block">
          <ul className="space-y-0.5">
            {SECTIONS.map((s) => (
              <li key={s.id}>
                <button
                  onClick={() => document.getElementById(`settings-${s.id}`)?.scrollIntoView({ behavior: "smooth", block: "start" })}
                  className="w-full rounded-lg px-3 py-1.5 text-left text-[13.5px] font-medium text-muted hover:bg-raised hover:text-ink"
                >
                  {s.label}
                </button>
              </li>
            ))}
          </ul>
        </nav>
        <div className="min-w-0 max-w-3xl flex-1 space-y-12">
          <Appearance />
          <ReaderDefaults />
          <LibrarySettings />
          <Storage />
          <Shortcuts />
          <About />
        </div>
      </div>
    </div>
  );
}

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={`settings-${id}`} className="scroll-mt-6">
      <h2 className="mb-1 text-[19px] font-bold tracking-[-0.01em]">{title}</h2>
      <div className="divide-y divide-line">{children}</div>
    </section>
  );
}

function Field({ label, hint, children, stacked }: { label: string; hint?: ReactNode; children: ReactNode; stacked?: boolean }) {
  return (
    <div className={clsx("py-4", stacked ? "space-y-3" : "flex items-center justify-between gap-6")}>
      <div className="min-w-0">
        <div className="text-[14px] font-semibold">{label}</div>
        {hint && <div className="mt-0.5 text-[12.5px] text-muted">{hint}</div>}
      </div>
      <div className={clsx(!stacked && "shrink-0")}>{children}</div>
    </div>
  );
}

// ---------------------------------------------------------------------------

function Appearance() {
  const s = useSettings((x) => x.settings);
  const update = useSettings((x) => x.update);
  const theme = THEMES.find((t) => t.id === s.theme) ?? THEMES[0];
  const effectiveAccent = s.accent ?? theme.swatch[3];
  return (
    <Section id="appearance" title="Appearance">
      <Field label="Theme" stacked>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {THEMES.map((t) => {
            const active = t.id === s.theme;
            return (
              <button
                key={t.id}
                onClick={() => update({ theme: t.id })}
                className={clsx(
                  "group relative overflow-hidden rounded-xl border-2 text-left transition-colors",
                  active ? "border-accent" : "border-line hover:border-faint/70",
                )}
              >
                <div className="relative flex h-24 gap-1.5 p-2.5" style={{ background: t.swatch[0] }}>
                  <div className="w-5 rounded" style={{ background: t.swatch[1] }} />
                  <div className="flex-1 rounded p-2" style={{ background: t.swatch[1] }}>
                    <div className="h-1.5 w-3/5 rounded-full" style={{ background: t.swatch[2], opacity: 0.85 }} />
                    <div className="mt-1.5 h-1.5 w-2/5 rounded-full" style={{ background: t.swatch[2], opacity: 0.4 }} />
                    <div className="mt-3 h-4 w-12 rounded" style={{ background: s.accent ?? t.swatch[3] }} />
                  </div>
                  <span className="absolute right-3 bottom-1 text-[30px] leading-none font-bold opacity-25" style={{ color: t.swatch[2] }}>
                    {t.kanji}
                  </span>
                </div>
                <div className="flex items-center justify-between bg-raised px-3 py-2">
                  <span>
                    <span className="block text-[13px] font-semibold">{t.name}</span>
                    <span className="block text-[11.5px] text-muted">{t.note}</span>
                  </span>
                  {active && <Check className="size-4 text-accent" />}
                </div>
              </button>
            );
          })}
        </div>
      </Field>
      <Field label="Accent colour" hint={s.accent ? "A custom accent overrides the theme's own." : `Using ${theme.name}'s own accent.`} stacked>
        <div className="flex flex-wrap items-center gap-2">
          {ACCENTS.map((a) => (
            <button
              key={a.hex}
              title={`${a.name} ${a.kanji}`}
              aria-label={a.name}
              onClick={() => update({ accent: a.hex })}
              className={clsx("flex size-9 items-center justify-center rounded-full ring-offset-2 ring-offset-panel transition-shadow", effectiveAccent.toLowerCase() === a.hex && "ring-2 ring-ink")}
              style={{ background: a.hex }}
            >
              {effectiveAccent.toLowerCase() === a.hex && <Check className="size-4 text-accent-ink" strokeWidth={3} />}
            </button>
          ))}
          <label
            title="Pick any colour"
            className="relative flex size-9 cursor-pointer items-center justify-center rounded-full border border-dashed border-faint text-muted hover:text-ink"
          >
            <Pipette className="size-4" />
            <input
              type="color"
              value={effectiveAccent}
              onChange={(e) => update({ accent: e.target.value })}
              className="absolute inset-0 cursor-pointer opacity-0"
              aria-label="Custom accent colour"
            />
          </label>
          {s.accent && (
            <Button size="sm" variant="ghost" icon={<RotateCcw className="size-4" />} onClick={() => update({ accent: null })}>
              Use theme accent
            </Button>
          )}
        </div>
      </Field>
      <Field label="Cover size" hint="Size of covers in the library and browse grids.">
        <div className="flex w-56 items-center gap-3">
          <input type="range" min={120} max={240} step={4} value={s.cardSize} onChange={(e) => update({ cardSize: Number(e.target.value) })} className="flex-1" />
          <span className="tabular w-10 text-right text-[12.5px] text-muted">{s.cardSize}</span>
        </div>
      </Field>
      <Field label="Show AniList charts on Home" hint="Trending manga from AniList, shown when the AniList source is installed.">
        <Switch checked={s.homeShowCharts} onChange={(homeShowCharts) => update({ homeShowCharts })} label="Show charts on Home" />
      </Field>
    </Section>
  );
}

function ReaderDefaults() {
  const r = useSettings((x) => x.settings.reader);
  const set = useSettings((x) => x.updateReader);
  return (
    <Section id="reader" title="Reader">
      <Field label="Default reading mode" hint="Each series remembers its own mode once you change it in the reader.">
        <Segmented
          size="sm"
          value={r.mode}
          onChange={(mode) => set({ mode })}
          options={[
            { value: "rtl", label: "Right to left" },
            { value: "ltr", label: "Left to right" },
            { value: "vertical", label: "Vertical" },
          ]}
        />
      </Field>
      <Field label="Use vertical mode for long-strip series" hint="Webtoons and other long-strip series open as a continuous scroll.">
        <Switch checked={r.autoVerticalForStrips} onChange={(autoVerticalForStrips) => set({ autoVerticalForStrips })} label="Vertical for long strips" />
      </Field>
      <Field label="Pages per screen">
        <Segmented
          size="sm"
          value={r.layout}
          onChange={(layout) => set({ layout })}
          options={[
            { value: "single", label: "One" },
            { value: "double", label: "Two" },
            { value: "auto", label: "Automatic" },
          ]}
        />
      </Field>
      <Field label="Fit pages to">
        <Segmented
          size="sm"
          value={r.fit}
          onChange={(fit) => set({ fit })}
          options={[
            { value: "contain", label: "Screen" },
            { value: "width", label: "Width" },
            { value: "height", label: "Height" },
            { value: "original", label: "Original" },
          ]}
        />
      </Field>
      <Field label="Background">
        <Segmented
          size="sm"
          value={r.background}
          onChange={(background) => set({ background })}
          options={[
            { value: "black", label: "Black" },
            { value: "gray", label: "Gray" },
            { value: "white", label: "White" },
            { value: "theme", label: "Theme" },
          ]}
        />
      </Field>
      <Field label="Pages to preload" hint="More pages load ahead of you at the cost of bandwidth.">
        <Select
          label="Pages to preload"
          value={String(r.preload)}
          onChange={(v) => set({ preload: Number(v) })}
          options={[1, 2, 3, 4, 6, 8, 10].map((n) => ({ value: String(n), label: `${n} page${n === 1 ? "" : "s"}` }))}
          className="w-36"
        />
      </Field>
      <Field label="Turn pages by clicking the sides of the screen">
        <Switch checked={r.tapZones} onChange={(tapZones) => set({ tapZones })} label="Click zones" />
      </Field>
      <Field label="Turn pages with the mouse wheel">
        <Switch checked={r.wheelPaging} onChange={(wheelPaging) => set({ wheelPaging })} label="Wheel paging" />
      </Field>
      <Field label="Show the first page alone in two-page mode">
        <Switch checked={r.coverAlone} onChange={(coverAlone) => set({ coverAlone })} label="Cover alone" />
      </Field>
      <Field label="Show page number">
        <Switch checked={r.showPageNumber} onChange={(showPageNumber) => set({ showPageNumber })} label="Page number" />
      </Field>
      <Field label="Reset reader defaults" hint="Series with their own settings keep them.">
        <Button size="sm" icon={<RotateCcw className="size-4" />} onClick={() => set(DEFAULT_READER)}>
          Reset
        </Button>
      </Field>
    </Section>
  );
}

function LibrarySettings() {
  const s = useSettings((x) => x.settings);
  const update = useSettings((x) => x.update);
  const [cats, setCats] = useState(false);
  const { data: status } = useQuery({ queryKey: ["update-status"], queryFn: api.libraryUpdateStatus });
  return (
    <Section id="library" title="Library">
      <Field
        label="Check for new chapters"
        hint={status?.lastUpdate ? `Last checked ${relativeTime(status.lastUpdate)}.` : "Runs in the background while Yomu is open."}
      >
        <Select
          label="Update interval"
          value={String(s.autoUpdateHours)}
          onChange={(v) => update({ autoUpdateHours: Number(v) })}
          options={[
            { value: "0", label: "Only when I ask" },
            { value: "6", label: "Every 6 hours" },
            { value: "12", label: "Every 12 hours" },
            { value: "24", label: "Every day" },
            { value: "72", label: "Every 3 days" },
            { value: "168", label: "Every week" },
          ]}
          className="w-44"
        />
      </Field>
      <Field label="Skip finished series" hint="Completed and cancelled series aren't checked.">
        <Switch checked={s.updateOnlyOngoing} onChange={(updateOnlyOngoing) => update({ updateOnlyOngoing })} label="Skip finished series" />
      </Field>
      <Field label="Download new chapters automatically" hint="Only for sources that allow offline downloads.">
        <Switch checked={s.autoDownloadNew} onChange={(autoDownloadNew) => update({ autoDownloadNew })} label="Auto-download" />
      </Field>
      <Field label="Categories" hint="Group your library into shelves.">
        <Button size="sm" onClick={() => setCats(true)}>
          Edit categories
        </Button>
      </Field>
      <ManageCategoriesDialog open={cats} onClose={() => setCats(false)} />
    </Section>
  );
}

const CACHE_SIZES = [256, 512, 1024, 2048, 4096, 8192];

function Storage() {
  const qc = useQueryClient();
  const s = useSettings((x) => x.settings);
  const update = useSettings((x) => x.update);
  const { data: info, refetch } = useQuery({ queryKey: ["storage"], queryFn: api.storageInfo });
  const [confirm, setConfirm] = useState(false);
  const [clearing, setClearing] = useState(false);

  const chooseFolder = async () => {
    const dir = await open({ directory: true, title: "Choose where downloads are saved" });
    if (typeof dir === "string") {
      update({ downloadDir: dir });
      setTimeout(() => qc.invalidateQueries({ queryKey: ["storage"] }), 500);
    }
  };
  const clear = async () => {
    setClearing(true);
    try {
      await api.clearImageCache();
      await refetch();
      toast.success("Image cache cleared");
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setClearing(false);
    }
  };

  return (
    <Section id="storage" title="Downloads and storage">
      <Field
        label="Download folder"
        hint={
          <span className="selectable break-all" title={info?.downloadsDir}>
            {info?.downloadsDir ?? ""}
            {info && `, ${bytes(info.downloadsBytes)} used`}
          </span>
        }
      >
        <div className="flex items-center gap-1.5">
          <IconButton label="Open download folder" onClick={() => api.openFolder("downloads")}>
            <FolderOpen className="size-[18px]" />
          </IconButton>
          <Button size="sm" onClick={chooseFolder}>
            Change
          </Button>
          {s.downloadDir && (
            <Button size="sm" variant="ghost" onClick={() => (update({ downloadDir: null }), setTimeout(() => refetch(), 500))}>
              Use default
            </Button>
          )}
        </div>
      </Field>
      <Field label="Image cache limit" hint={info ? `Covers and pages you've viewed: ${bytes(info.imageCacheBytes)} of ${bytes(s.imageCacheMb * 1024 * 1024)}. The oldest images are removed first.` : undefined}>
        <div className="flex items-center gap-2">
          <Select
            label="Image cache limit"
            value={String(s.imageCacheMb)}
            onChange={(v) => update({ imageCacheMb: Number(v) })}
            options={CACHE_SIZES.map((mb) => ({ value: String(mb), label: mb >= 1024 ? `${mb / 1024} GB` : `${mb} MB` }))}
            className="w-28"
          />
          <Button size="sm" loading={clearing} onClick={() => setConfirm(true)}>
            Clear cache
          </Button>
        </div>
      </Field>
      <Field label="Local manga folders" hint="Change these under Sources, Local files.">
        <div className="max-w-[320px] text-right text-[12.5px] text-muted">
          {info?.localFolders.map((f) => (
            <div key={f} className="selectable truncate" title={f}>
              {f}
            </div>
          ))}
        </div>
      </Field>
      <Field label="App data" hint="Library database, settings and logs.">
        <div className="flex gap-1.5">
          <Button size="sm" onClick={() => api.openFolder("data")}>
            Open data folder
          </Button>
          <Button size="sm" variant="ghost" onClick={() => api.openFolder("logs")}>
            Open logs
          </Button>
        </div>
      </Field>
      <ConfirmDialog
        open={confirm}
        onClose={() => setConfirm(false)}
        title="Clear the image cache?"
        message="Covers and pages load again from the source the next time you see them. Downloads aren't affected."
        confirmLabel="Clear cache"
        onConfirm={clear}
      />
    </Section>
  );
}

const SHORTCUTS: [string, string][] = [
  ["Ctrl K or /", "Search"],
  ["Alt Left / Alt Right", "Back and forward"],
  ["Left / Right", "Turn pages (follows reading direction)"],
  ["Space / Shift Space", "Scroll down or up, then turn the page"],
  ["Home / End", "First or last page"],
  ["[ and ]", "Previous or next chapter"],
  ["+ and -, 0", "Zoom in and out, reset zoom"],
  ["F or F11", "Full screen"],
  ["M or Enter", "Show or hide the reader menu"],
  ["Esc", "Leave full screen, then the reader"],
];

function Shortcuts() {
  return (
    <Section id="shortcuts" title="Keyboard shortcuts">
      <div className="grid grid-cols-1 gap-x-8 py-3 sm:grid-cols-2">
        {SHORTCUTS.map(([keys, what]) => (
          <div key={keys} className="flex items-center justify-between gap-4 border-b border-line/60 py-2 text-[13px]">
            <span className="text-muted">{what}</span>
            <span className="flex shrink-0 gap-1">
              {keys.split(" ").map((k, i) =>
                /^(or|and|\/|,)$/.test(k) ? (
                  <span key={i} className="text-faint">
                    {k}
                  </span>
                ) : (
                  <kbd key={i} className="rounded-md border border-line bg-sunken px-1.5 py-0.5 text-[11.5px] font-semibold text-ink">
                    {k.replace(/,$/, "")}
                  </kbd>
                ),
              )}
            </span>
          </div>
        ))}
      </div>
    </Section>
  );
}

function About() {
  const { data: info } = useQuery({ queryKey: ["storage"], queryFn: api.storageInfo });
  return (
    <Section id="about" title="About">
      <div className="flex items-center gap-4 py-5">
        <Seal size={56} />
        <div>
          <div className="text-[17px] font-bold">Yomu</div>
          <div className="text-[13px] text-muted">Version {info?.version ?? ""}, a manga reader for Windows</div>
        </div>
      </div>
      <div className="space-y-3 py-4 text-[13px] text-muted">
        <p>
          Yomu reads only from sources that offer public APIs or files you own. It doesn't get around sign-ins, paywalls or DRM. For licensed series, it links to
          the publisher's official reader.
        </p>
        <p>
          Manga data and chapters from{" "}
          <button className="font-semibold text-accent hover:underline" onClick={() => openExternal("https://mangadex.org")}>
            MangaDex
          </button>
          , which is run by volunteers and scanlation groups who deserve your support. Charts and metadata from{" "}
          <button className="font-semibold text-accent hover:underline" onClick={() => openExternal("https://anilist.co")}>
            AniList
          </button>
          . Inspired by Mihon and Tachiyomi.
        </p>
      </div>
    </Section>
  );
}
