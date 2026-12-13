import { X } from "lucide-react";
import type { ReactNode } from "react";
import { IconButton, Segmented, Switch } from "../components/ui";
import type { ReaderSettings } from "../lib/types";

function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="py-3">
      <div className="mb-2 flex items-center justify-between gap-3">
        <span className="text-[13px] font-semibold">{label}</span>
      </div>
      {children}
      {hint && <p className="mt-1.5 text-[11.5px] text-faint">{hint}</p>}
    </div>
  );
}

function ToggleRow({ label, hint, checked, onChange }: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="flex items-start justify-between gap-4 py-3">
      <div>
        <div className="text-[13px] font-semibold">{label}</div>
        {hint && <p className="mt-0.5 text-[11.5px] text-faint">{hint}</p>}
      </div>
      <Switch checked={checked} onChange={onChange} label={label} />
    </div>
  );
}

function Slider({ value, min, max, step, onChange, format }: { value: number; min: number; max: number; step: number; onChange: (v: number) => void; format: (v: number) => string }) {
  return (
    <div className="flex items-center gap-3">
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} className="flex-1" />
      <span className="tabular w-12 text-right text-[12.5px] text-muted">{format(value)}</span>
    </div>
  );
}

export function ReaderSettingsPanel({
  settings,
  onChange,
  onModeChange,
  onClose,
}: {
  settings: ReaderSettings;
  onChange: (patch: Partial<ReaderSettings>) => void;
  onModeChange: (mode: ReaderSettings["mode"]) => void;
  onClose: () => void;
}) {
  const vertical = settings.mode === "vertical";
  return (
    <aside
      className="animate-rise absolute top-0 right-0 bottom-0 z-30 flex w-[340px] flex-col border-l border-line bg-panel/97 text-ink shadow-float backdrop-blur"
      onMouseUp={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
    >
      <div className="flex items-center justify-between px-5 pt-4 pb-2">
        <h2 className="text-[16px] font-bold">Reader settings</h2>
        <IconButton label="Close settings" size="sm" onClick={onClose}>
          <X className="size-4" />
        </IconButton>
      </div>
      <div className="flex-1 divide-y divide-line overflow-y-auto px-5 pb-6">
        <Row label="Reading mode" hint="Saved for this series.">
          <Segmented
            size="sm"
            value={settings.mode}
            onChange={onModeChange}
            options={[
              { value: "rtl", label: "Right to left" },
              { value: "ltr", label: "Left to right" },
              { value: "vertical", label: "Vertical" },
            ]}
          />
        </Row>
        {!vertical && (
          <Row label="Pages per screen" hint="Automatic shows two pages when the window is wider than it is tall.">
            <Segmented
              size="sm"
              value={settings.layout}
              onChange={(layout) => onChange({ layout })}
              options={[
                { value: "single", label: "One" },
                { value: "double", label: "Two" },
                { value: "auto", label: "Automatic" },
              ]}
            />
          </Row>
        )}
        {!vertical && (
          <Row label="Fit">
            <Segmented
              size="sm"
              value={settings.fit}
              onChange={(fit) => onChange({ fit })}
              options={[
                { value: "contain", label: "Screen" },
                { value: "width", label: "Width" },
                { value: "height", label: "Height" },
                { value: "original", label: "Original" },
              ]}
            />
          </Row>
        )}
        {vertical && (
          <Row label="Strip width">
            <Slider value={settings.verticalWidth} min={400} max={1600} step={20} onChange={(verticalWidth) => onChange({ verticalWidth })} format={(v) => `${v}px`} />
          </Row>
        )}
        {vertical && (
          <Row label="Gap between pages">
            <Slider value={settings.verticalGap} min={0} max={48} step={4} onChange={(verticalGap) => onChange({ verticalGap })} format={(v) => `${v}px`} />
          </Row>
        )}
        <Row label="Zoom" hint="Ctrl + mouse wheel, or + and - keys.">
          <Slider value={settings.zoom} min={0.5} max={3} step={0.05} onChange={(zoom) => onChange({ zoom })} format={(v) => `${Math.round(v * 100)}%`} />
        </Row>
        <Row label="Brightness">
          <Slider value={settings.brightness} min={30} max={130} step={5} onChange={(brightness) => onChange({ brightness })} format={(v) => `${v}%`} />
        </Row>
        <Row label="Background">
          <Segmented
            size="sm"
            value={settings.background}
            onChange={(background) => onChange({ background })}
            options={[
              { value: "black", label: "Black" },
              { value: "gray", label: "Gray" },
              { value: "white", label: "White" },
              { value: "theme", label: "Theme" },
            ]}
          />
        </Row>
        <Row label="Pages to preload">
          <Slider value={settings.preload} min={1} max={10} step={1} onChange={(preload) => onChange({ preload })} format={(v) => String(v)} />
        </Row>
        {!vertical && (
          <ToggleRow label="Turn pages by clicking the sides" hint="The middle of the screen shows the menu." checked={settings.tapZones} onChange={(tapZones) => onChange({ tapZones })} />
        )}
        {!vertical && (
          <ToggleRow label="Turn pages with the mouse wheel" checked={settings.wheelPaging} onChange={(wheelPaging) => onChange({ wheelPaging })} />
        )}
        {!vertical && (
          <ToggleRow label="Show the first page alone" hint="Keeps two-page spreads aligned after a cover." checked={settings.coverAlone} onChange={(coverAlone) => onChange({ coverAlone })} />
        )}
        <ToggleRow label="Show page number" checked={settings.showPageNumber} onChange={(showPageNumber) => onChange({ showPageNumber })} />
      </div>
    </aside>
  );
}
