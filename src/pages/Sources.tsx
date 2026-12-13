import { useQuery, useQueryClient } from "@tanstack/react-query";
import { open } from "@tauri-apps/plugin-dialog";
import clsx from "clsx";
import { Activity, ChevronDown, ExternalLink as ExternalIcon, FolderPlus, ShieldCheck, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { openExternal } from "../components/ExternalLinks";
import { Button, Checkbox, Chip, EmptyState, IconButton, PageHeader, SearchInput, Segmented, Select, Switch } from "../components/ui";
import { api, errorMessage } from "../lib/api";
import { relativeTime } from "../lib/format";
import type { HealthReport, SettingDef, SourceView } from "../lib/types";
import { toast } from "../stores/ui";
import { SourceMark } from "./Browse";

/** Licensed services where manga is published officially. Links only. */
const OFFICIAL_SERVICES: { name: string; url: string; note: string }[] = [
  { name: "MANGA Plus by Shueisha", url: "https://mangaplus.shueisha.co.jp", note: "Simulpub Shonen Jump series, free latest chapters" },
  { name: "VIZ Shonen Jump", url: "https://www.viz.com/shonenjump", note: "Weekly Shonen Jump in English with a subscription" },
  { name: "K MANGA by Kodansha", url: "https://kmanga.kodansha.com", note: "Kodansha series in English" },
  { name: "Azuki", url: "https://www.azuki.co", note: "Licensed manga from many publishers" },
  { name: "Comikey", url: "https://comikey.com", note: "Manga and manhwa with simultaneous releases" },
  { name: "BOOK☆WALKER", url: "https://global.bookwalker.jp", note: "Digital volumes from Kadokawa and others" },
  { name: "Shonen Jump+", url: "https://shonenjumpplus.com", note: "Japanese web magazine by Shueisha" },
  { name: "WEBTOON", url: "https://www.webtoons.com", note: "Official vertical comics" },
  { name: "INKR Comics", url: "https://comics.inkr.com", note: "Licensed manga, manhwa and manhua" },
];

export default function Sources() {
  const qc = useQueryClient();
  const { data: sources = [], isLoading } = useQuery({ queryKey: ["sources"], queryFn: api.listSources });
  const [tab, setTab] = useState<"installed" | "available">("installed");
  const [checking, setChecking] = useState(false);
  const list = sources.filter((s) => (tab === "installed" ? s.enabled : !s.enabled));

  const checkAll = async () => {
    setChecking(true);
    await Promise.all(sources.filter((s) => s.enabled).map((s) => api.checkSourceHealth(s.id).catch(() => null)));
    await qc.invalidateQueries({ queryKey: ["sources"] });
    setChecking(false);
  };

  return (
    <div className="pb-16">
      <PageHeader
        title="Sources"
        subtitle="Install the catalogues you want, pick their languages and check that they're reachable."
        actions={
          <>
            <Segmented
              value={tab}
              onChange={setTab}
              options={[
                { value: "installed", label: `Installed ${sources.filter((s) => s.enabled).length}` },
                { value: "available", label: `Available ${sources.filter((s) => !s.enabled).length}` },
              ]}
            />
            <Button icon={<Activity className="size-4" />} loading={checking} onClick={checkAll}>
              Check all
            </Button>
          </>
        }
      />
      <div className="space-y-3 px-8">
        {isLoading && Array.from({ length: 3 }, (_, i) => <div key={i} className="skeleton h-28 rounded-xl" />)}
        {!isLoading && list.length === 0 && (
          <EmptyState title={tab === "installed" ? "No sources installed" : "Everything is installed"}>
            {tab === "installed" ? "Install a source from the Available tab to browse and read." : "Uninstalled sources show up here."}
          </EmptyState>
        )}
        {list.map((s) => (
          <SourceCard key={s.id} s={s} />
        ))}
      </div>

      <section className="mt-12 px-8">
        <h2 className="text-[19px] font-bold tracking-[-0.01em]">Read officially</h2>
        <p className="mt-1 max-w-2xl text-[13.5px] text-muted">
          These services publish manga under license and don't offer a public API, so Yomu links to them instead of reading them in the app. Series pages also link to their official publishers when AniList or MangaDex know them.
        </p>
        <div className="mt-4 grid gap-2 md:grid-cols-2 2xl:grid-cols-3">
          {OFFICIAL_SERVICES.map((o) => (
            <button
              key={o.url}
              onClick={() => openExternal(o.url)}
              className="flex items-start gap-3 rounded-xl border border-line bg-raised p-3.5 text-left hover:border-faint/60"
            >
              <ShieldCheck className="mt-0.5 size-4 shrink-0 text-accent" />
              <span className="min-w-0 flex-1">
                <span className="block text-[13.5px] font-semibold">{o.name}</span>
                <span className="block text-[12.5px] text-muted">{o.note}</span>
              </span>
              <ExternalIcon className="size-3.5 shrink-0 text-faint" />
            </button>
          ))}
        </div>
      </section>

      <section className="mx-8 mt-10 rounded-xl border border-dashed border-line p-5 text-[13px] text-muted">
        <h3 className="text-[14px] font-bold text-ink">Adding a source</h3>
        <p className="mt-1 max-w-3xl">
          Sources are Rust modules that implement the <code className="rounded bg-sunken px-1 text-ink">Source</code> trait and are registered in{" "}
          <code className="rounded bg-sunken px-1 text-ink">src-tauri/src/sources/mod.rs</code>. The guide in <code className="rounded bg-sunken px-1 text-ink">docs/SOURCE_EXTENSIONS.md</code> walks
          through filters, settings, rate limits and health checks. Only add providers whose terms allow API access.
        </p>
      </section>
    </div>
  );
}

function HealthLine({ h }: { h: HealthReport | null }) {
  if (!h) return <span className="text-faint">Not checked yet</span>;
  const color = h.status === "ok" ? "bg-emerald-400" : h.status === "degraded" ? "bg-amber-400" : "bg-red-400";
  const label = h.status === "ok" ? "Working" : h.status === "degraded" ? "Slow" : "Unreachable";
  return (
    <span className="flex items-center gap-1.5" title={`Checked ${relativeTime(h.checkedAt)}`}>
      <span className={clsx("size-2 rounded-full", color)} />
      <span className="font-semibold text-ink">{label}</span>
      <span className="truncate text-muted">
        {h.latencyMs != null && `${h.latencyMs} ms, `}
        {h.message}
      </span>
    </span>
  );
}

const KIND_LABEL = { remote: "Online catalogue", local: "Files on this computer", metadata: "Metadata and charts" };

function SourceCard({ s }: { s: SourceView }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [checking, setChecking] = useState(false);

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["sources"] });
    qc.invalidateQueries({ queryKey: ["browse", s.id] });
    qc.invalidateQueries({ queryKey: ["search", s.id] });
    qc.invalidateQueries({ queryKey: ["filters", s.id] });
  };
  const toggle = async () => {
    try {
      await api.setSourceEnabled(s.id, !s.enabled);
      refresh();
      toast.success(s.enabled ? `Uninstalled ${s.name}` : `Installed ${s.name}`);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  const check = async () => {
    setChecking(true);
    try {
      await api.checkSourceHealth(s.id);
      qc.invalidateQueries({ queryKey: ["sources"] });
    } finally {
      setChecking(false);
    }
  };
  const setConfig = async (patch: Record<string, unknown>) => {
    try {
      await api.setSourceConfig(s.id, { ...s.config, ...patch });
      refresh();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const hasSettings = s.languages.length > 0 || s.settings.length > 0;
  return (
    <div className="rounded-xl border border-line bg-raised">
      <div className="flex items-center gap-4 p-4">
        <SourceMark id={s.id} name={s.name} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-2.5">
            <span className="text-[15px] font-bold">{s.name}</span>
            <span className="text-[12px] text-faint">Version {s.version}</span>
            <span className="text-[12px] text-faint">{KIND_LABEL[s.kind]}</span>
          </div>
          <p className="mt-0.5 text-[13px] text-muted">{s.description}</p>
          {s.enabled && (
            <div className="mt-1.5 text-[12.5px]">
              <HealthLine h={s.health} />
            </div>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {s.enabled && (
            <IconButton label="Check connection" onClick={check} disabled={checking}>
              <Activity className={clsx("size-[18px]", checking && "animate-pulse text-accent")} />
            </IconButton>
          )}
          {s.enabled && hasSettings && (
            <Button size="sm" variant="ghost" onClick={() => setOpen(!open)}>
              Settings <ChevronDown className={clsx("size-4 transition-transform", open && "rotate-180")} />
            </Button>
          )}
          <Button size="sm" variant={s.enabled ? "secondary" : "primary"} onClick={toggle}>
            {s.enabled ? "Uninstall" : "Install"}
          </Button>
        </div>
      </div>
      {open && s.enabled && (
        <div className="space-y-6 border-t border-line px-4 py-5 sm:pl-[76px]">
          <dl className="flex flex-wrap gap-x-8 gap-y-1 text-[12.5px]">
            <div>
              <dt className="inline text-faint">Rate limit </dt>
              <dd className="inline text-muted">{s.rateLimit}</dd>
            </div>
            <div>
              <dt className="inline text-faint">Offline downloads </dt>
              <dd className="inline text-muted">{s.allowsDownloads ? "Allowed" : s.kind === "local" ? "Not needed" : "Not allowed"}</dd>
            </div>
            {s.website && (
              <button onClick={() => openExternal(s.website!)} className="flex items-center gap-1 text-accent hover:underline">
                Website <ExternalIcon className="size-3" />
              </button>
            )}
          </dl>
          {s.languages.length > 0 && (
            <LanguagePicker s={s} value={(s.config.languages as string[] | undefined) ?? s.defaultLanguages} onChange={(languages) => setConfig({ languages })} />
          )}
          {s.settings.map((def) => (
            <SettingField key={def.key} def={def} value={s.config[def.key]} onChange={(v) => setConfig({ [def.key]: v })} />
          ))}
        </div>
      )}
    </div>
  );
}

function LanguagePicker({ s, value, onChange }: { s: SourceView; value: string[]; onChange: (v: string[]) => void }) {
  const [q, setQ] = useState("");
  const shown = useMemo(
    () => s.languages.filter((l) => !q || l.name.toLowerCase().includes(q.toLowerCase()) || l.code.includes(q.toLowerCase())),
    [s.languages, q],
  );
  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h4 className="text-[13.5px] font-semibold">Languages</h4>
          <p className="text-[12.5px] text-muted">Chapters and search results are limited to these. Leave all unticked to show every language.</p>
        </div>
        <SearchInput value={q} onChange={setQ} placeholder="Find a language" className="w-52" />
      </div>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {value.map((code) => (
          <Chip key={code} active onClick={() => onChange(value.filter((c) => c !== code))}>
            {s.languages.find((l) => l.code === code)?.name ?? code} ✕
          </Chip>
        ))}
      </div>
      <div className="mt-3 grid max-h-56 grid-cols-2 gap-x-4 gap-y-2 overflow-y-auto rounded-lg border border-line bg-sunken p-3 lg:grid-cols-3 2xl:grid-cols-4">
        {shown.map((l) => (
          <Checkbox
            key={l.code}
            checked={value.includes(l.code)}
            onChange={(on) => onChange(on ? [...value, l.code] : value.filter((c) => c !== l.code))}
            label={l.name}
          />
        ))}
      </div>
    </div>
  );
}

function SettingField({ def, value, onChange }: { def: SettingDef; value: unknown; onChange: (v: unknown) => void }) {
  const head = (
    <div>
      <h4 className="text-[13.5px] font-semibold">{def.label}</h4>
      <p className="text-[12.5px] text-muted">{def.description}</p>
    </div>
  );
  switch (def.type) {
    case "toggle":
      return (
        <div className="flex items-center justify-between gap-6">
          {head}
          <Switch checked={(value as boolean | undefined) ?? def.default} onChange={onChange} label={def.label} />
        </div>
      );
    case "select":
      return (
        <div className="flex items-center justify-between gap-6">
          {head}
          <Select
            label={def.label}
            value={(value as string | undefined) ?? def.default}
            onChange={onChange}
            options={def.options}
            className="w-52 shrink-0"
          />
        </div>
      );
    case "multiSelect": {
      const cur = (value as string[] | undefined) ?? def.default;
      return (
        <div>
          {head}
          <div className="mt-2 flex flex-wrap gap-1.5">
            {def.options.map((o) => (
              <Chip key={o.value} active={cur.includes(o.value)} onClick={() => onChange(cur.includes(o.value) ? cur.filter((x) => x !== o.value) : [...cur, o.value])}>
                {o.label}
              </Chip>
            ))}
          </div>
        </div>
      );
    }
    case "folderList":
      return <FolderList head={head} value={(value as string[] | undefined) ?? []} onChange={onChange} />;
  }
}

function FolderList({ head, value, onChange }: { head: React.ReactNode; value: string[]; onChange: (v: string[]) => void }) {
  const { data: storage } = useQuery({ queryKey: ["storage"], queryFn: api.storageInfo });
  const add = async () => {
    const dir = await open({ directory: true, title: "Choose a library folder" });
    if (typeof dir === "string" && !value.includes(dir)) onChange([...value, dir]);
  };
  const effective = value.length ? value : storage?.localFolders ?? [];
  return (
    <div>
      {head}
      <ul className="mt-2 divide-y divide-line rounded-lg border border-line bg-sunken">
        {effective.map((f) => (
          <li key={f} className="flex items-center gap-2 px-3 py-2 text-[12.5px]">
            <span className="selectable flex-1 truncate" title={f}>
              {f}
            </span>
            {!value.length && <span className="text-faint">Default</span>}
            {value.length > 0 && (
              <IconButton size="sm" label="Remove folder" onClick={() => onChange(value.filter((x) => x !== f))}>
                <Trash2 className="size-4" />
              </IconButton>
            )}
          </li>
        ))}
      </ul>
      <Button size="sm" className="mt-2" icon={<FolderPlus className="size-4" />} onClick={add}>
        Add folder
      </Button>
    </div>
  );
}
