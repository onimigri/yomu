import clsx from "clsx";
import { Minus, Plus, X } from "lucide-react";
import { useMemo, useState } from "react";
import { createPortal } from "react-dom";
import type { FilterDef, FilterValues } from "../lib/types";
import { Button, Chip, IconButton, SearchInput } from "./ui";

export function countActiveFilters(defs: FilterDef[], values: FilterValues): number {
  let n = 0;
  for (const d of defs) {
    const v = values[d.id];
    if (v === undefined) continue;
    if (d.type === "sort" || d.type === "select") {
      if (v !== d.default) n++;
    } else if (d.type === "multi") {
      const arr = v as string[];
      if (JSON.stringify([...arr].sort()) !== JSON.stringify([...d.default].sort())) n++;
    } else if (d.type === "triState") {
      const t = v as { include: string[]; exclude: string[] };
      n += t.include.length + t.exclude.length;
    }
  }
  return n;
}

/** Side panel rendering a source's filter definitions. */
export function FilterPanel({
  defs,
  values,
  onApply,
  onClose,
}: {
  defs: FilterDef[];
  values: FilterValues;
  onApply: (v: FilterValues) => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<FilterValues>(values);
  const set = (id: string, v: unknown) => setDraft((d) => ({ ...d, [id]: v }));

  return createPortal(
    <div className="fixed inset-0 z-50 flex justify-end">
      <div className="absolute inset-0 bg-black/40" onClick={onClose} />
      <aside className="animate-rise relative flex h-full w-[400px] max-w-full flex-col border-l border-line bg-panel shadow-float">
        <div className="flex items-center justify-between px-6 pt-5 pb-3">
          <h2 className="text-[17px] font-bold">Filters</h2>
          <IconButton label="Close filters" size="sm" onClick={onClose}>
            <X className="size-4" />
          </IconButton>
        </div>
        <div className="flex-1 space-y-6 overflow-y-auto px-6 pb-6">
          {defs.map((d) => (
            <section key={d.id}>
              <h3 className="mb-2.5 text-[12.5px] font-semibold text-muted">{d.label}</h3>
              {(d.type === "sort" || d.type === "select") && (
                <div className="flex flex-wrap gap-1.5">
                  {d.options.map((o) => (
                    <Chip key={o.value} active={(draft[d.id] ?? d.default) === o.value} onClick={() => set(d.id, o.value)}>
                      {o.label}
                    </Chip>
                  ))}
                </div>
              )}
              {d.type === "multi" && (
                <div className="flex flex-wrap gap-1.5">
                  {d.options.map((o) => {
                    const cur = (draft[d.id] as string[] | undefined) ?? d.default;
                    const on = cur.includes(o.value);
                    return (
                      <Chip key={o.value} active={on} onClick={() => set(d.id, on ? cur.filter((x) => x !== o.value) : [...cur, o.value])}>
                        {o.label}
                      </Chip>
                    );
                  })}
                </div>
              )}
              {d.type === "triState" && (
                <TriStateGroup
                  options={d.options}
                  value={(draft[d.id] as { include: string[]; exclude: string[] }) ?? { include: [], exclude: [] }}
                  onChange={(v) => set(d.id, v)}
                />
              )}
            </section>
          ))}
        </div>
        <div className="flex justify-between gap-2 border-t border-line px-6 py-3.5">
          <Button variant="ghost" onClick={() => setDraft({})}>
            Reset
          </Button>
          <Button
            variant="primary"
            onClick={() => {
              onApply(draft);
              onClose();
            }}
          >
            Apply filters
          </Button>
        </div>
      </aside>
    </div>,
    document.body,
  );
}

function TriStateGroup({
  options,
  value,
  onChange,
}: {
  options: { value: string; label: string; group?: string }[];
  value: { include: string[]; exclude: string[] };
  onChange: (v: { include: string[]; exclude: string[] }) => void;
}) {
  const [q, setQ] = useState("");
  const groups = useMemo(() => {
    const map = new Map<string, typeof options>();
    for (const o of options) {
      if (q && !o.label.toLowerCase().includes(q.toLowerCase())) continue;
      const g = o.group ?? "";
      if (!map.has(g)) map.set(g, []);
      map.get(g)!.push(o);
    }
    return [...map.entries()];
  }, [options, q]);

  // Cycle: neutral -> include -> exclude -> neutral
  const cycle = (id: string) => {
    if (value.include.includes(id)) onChange({ include: value.include.filter((x) => x !== id), exclude: [...value.exclude, id] });
    else if (value.exclude.includes(id)) onChange({ ...value, exclude: value.exclude.filter((x) => x !== id) });
    else onChange({ ...value, include: [...value.include, id] });
  };

  return (
    <div>
      <SearchInput value={q} onChange={setQ} placeholder="Find a tag" className="mb-3" />
      <p className="mb-3 text-[12px] text-faint">Click once to require a tag, twice to exclude it.</p>
      {groups.map(([g, opts]) => (
        <div key={g} className="mb-3">
          {g && <div className="mb-1.5 text-[12px] font-semibold text-faint">{g}</div>}
          <div className="flex flex-wrap gap-1.5">
            {opts.map((o) => {
              const inc = value.include.includes(o.value);
              const exc = value.exclude.includes(o.value);
              return (
                <button
                  key={o.value}
                  onClick={() => cycle(o.value)}
                  className={clsx(
                    "inline-flex h-7 items-center gap-1 rounded-full border px-2.5 text-[12.5px] font-medium transition-colors",
                    inc && "border-accent bg-accent/15 text-accent",
                    exc && "border-red-400/60 bg-red-500/10 text-red-400 line-through",
                    !inc && !exc && "border-line text-muted hover:border-faint hover:text-ink",
                  )}
                >
                  {inc && <Plus className="size-3" />}
                  {exc && <Minus className="size-3" />}
                  {o.label}
                </button>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}
