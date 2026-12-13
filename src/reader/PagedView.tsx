import clsx from "clsx";
import { RotateCw } from "lucide-react";
import { forwardRef, memo, useImperativeHandle, useRef, useState } from "react";
import type { FitMode } from "../lib/types";

export interface Dims {
  w: number;
  h: number;
}

export function isWide(d: Dims | undefined) {
  return !!d && d.w > d.h * 1.05;
}

/** Group pages into spreads for double-page mode. Wide pages stand alone. */
export function buildSpreads(count: number, double: boolean, dims: Record<number, Dims>, coverAlone: boolean): number[][] {
  if (!double) return Array.from({ length: count }, (_, i) => [i]);
  const spreads: number[][] = [];
  let i = 0;
  if (coverAlone && count > 0) {
    spreads.push([0]);
    i = 1;
  }
  while (i < count) {
    if (isWide(dims[i]) || i === count - 1 || isWide(dims[i + 1])) {
      spreads.push([i]);
      i += 1;
    } else {
      spreads.push([i, i + 1]);
      i += 2;
    }
  }
  return spreads;
}

export interface PagedHandle {
  /** Scroll within an overflowing page. Returns false when already at the edge. */
  scrollBy: (dy: number) => boolean;
  element: HTMLDivElement | null;
}

interface Props {
  spread: number[];
  urls: string[];
  rtl: boolean;
  fit: FitMode;
  zoom: number;
  onDims: (index: number, d: Dims) => void;
  onClickZone: (zone: "left" | "center" | "right") => void;
  onWheelPage: (dir: 1 | -1) => void;
  onZoom: (delta: number) => void;
  wheelPaging: boolean;
}

export const PagedView = forwardRef<PagedHandle, Props>(function PagedView(
  { spread, urls, rtl, fit, zoom, onDims, onClickZone, onWheelPage, onZoom, wheelPaging },
  ref,
) {
  const scroller = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; sl: number; st: number; moved: boolean } | null>(null);
  const wheelLock = useRef(0);

  useImperativeHandle(ref, () => ({
    element: scroller.current,
    scrollBy: (dy: number) => {
      const el = scroller.current;
      if (!el) return false;
      const max = el.scrollHeight - el.clientHeight;
      if (max <= 1) return false;
      if ((dy > 0 && el.scrollTop >= max - 1) || (dy < 0 && el.scrollTop <= 0)) return false;
      el.scrollBy({ top: dy, behavior: "smooth" });
      return true;
    },
  }));

  const double = spread.length === 2;
  // In right-to-left reading the first page of a spread sits on the right.
  const ordered = rtl ? [...spread].reverse() : spread;

  return (
    <div
      ref={scroller}
      className="absolute inset-0 flex overflow-auto"
      style={{ scrollbarWidth: "none" }}
      onMouseDown={(e) => {
        if (e.button !== 0) return;
        const el = scroller.current!;
        drag.current = { x: e.clientX, y: e.clientY, sl: el.scrollLeft, st: el.scrollTop, moved: false };
      }}
      onMouseMove={(e) => {
        const d = drag.current;
        if (!d || !(e.buttons & 1)) return;
        const dx = e.clientX - d.x;
        const dy = e.clientY - d.y;
        if (!d.moved && Math.hypot(dx, dy) < 6) return;
        const el = scroller.current!;
        if (el.scrollHeight <= el.clientHeight && el.scrollWidth <= el.clientWidth) return;
        d.moved = true;
        el.scrollLeft = d.sl - dx;
        el.scrollTop = d.st - dy;
      }}
      onMouseUp={(e) => {
        const d = drag.current;
        drag.current = null;
        if (e.button !== 0 || d?.moved) return;
        const x = e.clientX / window.innerWidth;
        onClickZone(x < 0.33 ? "left" : x > 0.67 ? "right" : "center");
      }}
      onWheel={(e) => {
        if (e.ctrlKey) {
          onZoom(e.deltaY < 0 ? 0.1 : -0.1);
          return;
        }
        if (!wheelPaging) return;
        const el = scroller.current!;
        const canScroll = el.scrollHeight > el.clientHeight + 1;
        const atEdge = e.deltaY > 0 ? el.scrollTop >= el.scrollHeight - el.clientHeight - 1 : el.scrollTop <= 0;
        if (canScroll && !atEdge) return;
        const now = Date.now();
        if (now - wheelLock.current < 350) return;
        wheelLock.current = now;
        onWheelPage(e.deltaY > 0 ? 1 : -1);
      }}
    >
      <div className={clsx("m-auto flex", double && "gap-0")} style={{ zoom }}>
        {ordered.map((i) => (
          <PageImage key={`${i}-${urls[i]}`} url={urls[i]} index={i} fit={fit} half={double} onDims={onDims} />
        ))}
      </div>
    </div>
  );
});

const fitClass = (fit: FitMode, half: boolean) => {
  switch (fit) {
    case "contain":
      return half ? "max-h-[100vh] max-w-[50vw]" : "max-h-[100vh] max-w-[100vw]";
    case "width":
      return half ? "w-[50vw] max-w-none" : "w-[100vw] max-w-none";
    case "height":
      return "h-[100vh] max-w-none";
    case "original":
      return "max-w-none";
  }
};

export const PageImage = memo(function PageImage({
  url,
  index,
  fit,
  half,
  onDims,
  strip,
  aspect,
}: {
  url: string;
  index: number;
  fit: FitMode;
  half: boolean;
  onDims: (index: number, d: Dims) => void;
  /** Vertical strip: full column width, height from the known aspect ratio. */
  strip?: boolean;
  aspect?: number;
}) {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<"loading" | "ok" | "error">("loading");
  const src = attempt ? `${url}&retry=${attempt}` : url;
  if (strip && state !== "error")
    return (
      <div className="relative w-full">
        {state === "loading" && (
          <div className="absolute inset-0 flex min-h-[40vh] items-center justify-center">
            <div className="size-8 animate-spin rounded-full border-2 border-white/15 border-t-white/60" />
          </div>
        )}
        <img
          src={src}
          alt={`Page ${index + 1}`}
          draggable={false}
          decoding="async"
          style={aspect ? { aspectRatio: aspect } : undefined}
          onLoad={(e) => {
            setState("ok");
            onDims(index, { w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight });
          }}
          onError={() => setState("error")}
          className={clsx("reader-page block h-auto w-full select-none", state === "loading" && "opacity-0")}
        />
      </div>
    );
  if (state === "error")
    return (
      <div className="flex h-[100vh] w-[min(70vh,100vw)] max-w-full flex-col items-center justify-center gap-3 text-white/70">
        <p className="text-[14px]">Page {index + 1} didn't load.</p>
        <button
          onMouseUp={(e) => e.stopPropagation()}
          onClick={() => {
            setState("loading");
            setAttempt((a) => a + 1);
          }}
          className="flex items-center gap-2 rounded-lg border border-white/20 px-3 py-1.5 text-[13px] font-semibold hover:bg-white/10"
        >
          <RotateCw className="size-4" /> Try again
        </button>
      </div>
    );
  return (
    <div className="relative">
      {state === "loading" && (
        <div className={clsx("flex items-center justify-center", half ? "h-[100vh] w-[35vh]" : "h-[100vh] w-[70vh]")}>
          <div className="size-8 animate-spin rounded-full border-2 border-white/15 border-t-white/60" />
        </div>
      )}
      <img
        src={src}
        alt={`Page ${index + 1}`}
        draggable={false}
        decoding="async"
        onLoad={(e) => {
          setState("ok");
          onDims(index, { w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight });
        }}
        onError={() => setState("error")}
        className={clsx("reader-page block object-contain select-none", fitClass(fit, half), state === "loading" && "absolute size-0 opacity-0")}
      />
    </div>
  );
});
