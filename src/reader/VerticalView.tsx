import { forwardRef, memo, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { PageImage, type Dims } from "./PagedView";

export interface VerticalHandle {
  scrollBy: (dy: number) => void;
  scrollToPage: (i: number) => void;
}

interface Props {
  urls: string[];
  initialPage: number;
  width: number;
  gap: number;
  zoom: number;
  preload: number;
  dims: Record<number, Dims>;
  onDims: (index: number, d: Dims) => void;
  onPage: (index: number) => void;
  onToggleUi: () => void;
  onZoom: (delta: number) => void;
  header?: ReactNode;
  footer?: ReactNode;
}

/**
 * Continuous vertical strip. Only pages near the viewport hold an <img>;
 * the rest keep their measured (or estimated) height as empty slots.
 */
export const VerticalView = forwardRef<VerticalHandle, Props>(function VerticalView(
  { urls, initialPage, width, gap, zoom, preload, dims, onDims, onPage, onToggleUi, onZoom, header, footer },
  ref,
) {
  const scroller = useRef<HTMLDivElement>(null);
  const slots = useRef<(HTMLDivElement | null)[]>([]);
  const [current, setCurrent] = useState(initialPage);
  const currentRef = useRef(initialPage);
  const [colWidth, setColWidth] = useState(width);

  const measure = useCallback(() => {
    const el = scroller.current;
    if (el) setColWidth(Math.min(width * zoom, el.clientWidth));
  }, [width, zoom]);

  useLayoutEffect(() => {
    measure();
    const ro = new ResizeObserver(measure);
    if (scroller.current) ro.observe(scroller.current);
    return () => ro.disconnect();
  }, [measure]);

  const scrollToPage = useCallback((i: number) => {
    const slot = slots.current[i];
    if (slot && scroller.current) scroller.current.scrollTop = slot.offsetTop;
  }, []);

  useImperativeHandle(ref, () => ({
    scrollBy: (dy: number) => scroller.current?.scrollBy({ top: dy, behavior: "smooth" }),
    scrollToPage,
  }));

  // Jump to the resume position once on mount.
  useLayoutEffect(() => {
    if (initialPage > 0) scrollToPage(initialPage);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    let frame = 0;
    const onScroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const line = el.scrollTop + el.clientHeight * 0.3;
        // Binary search for the last slot starting above the reading line.
        let lo = 0;
        let hi = urls.length - 1;
        let found = 0;
        while (lo <= hi) {
          const mid = (lo + hi) >> 1;
          const top = slots.current[mid]?.offsetTop ?? 0;
          if (top <= line) {
            found = mid;
            lo = mid + 1;
          } else hi = mid - 1;
        }
        if (el.scrollTop + el.clientHeight >= el.scrollHeight - 4) found = urls.length - 1;
        if (found !== currentRef.current) {
          currentRef.current = found;
          setCurrent(found);
          onPage(found);
        }
      });
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      el.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(frame);
    };
  }, [urls.length, onPage]);

  const from = Math.max(0, current - 3);
  const to = Math.min(urls.length - 1, current + Math.max(3, preload) + 1);

  return (
    <div
      ref={scroller}
      className="absolute inset-0 overflow-y-auto"
      onClick={onToggleUi}
      onWheel={(e) => {
        if (e.ctrlKey) {
          e.preventDefault();
          onZoom(e.deltaY < 0 ? 0.1 : -0.1);
        }
      }}
    >
      <div className="mx-auto" style={{ width: colWidth }}>
        {header}
        {urls.map((url, i) => (
          <Slot
            key={i}
            ref={(el) => {
              slots.current[i] = el;
            }}
            index={i}
            url={url}
            render={i >= from && i <= to}
            dims={dims[i]}
            width={colWidth}
            gap={gap}
            onDims={onDims}
          />
        ))}
        {footer}
      </div>
    </div>
  );
});

const Slot = memo(
  forwardRef<HTMLDivElement, { index: number; url: string; render: boolean; dims?: Dims; width: number; gap: number; onDims: (i: number, d: Dims) => void }>(
    function Slot({ index, url, render, dims, width, gap, onDims }, ref) {
      const height = dims ? Math.round((width * dims.h) / dims.w) : Math.round(width * 1.42);
      return (
        <div ref={ref} style={{ minHeight: dims ? undefined : height, marginBottom: gap }} className="relative w-full">
          {render ? (
            <PageImage url={url} index={index} fit="original" half={false} onDims={onDims} strip aspect={dims ? dims.w / dims.h : undefined} />
          ) : (
            <div style={{ height }} />
          )}
        </div>
      );
    },
  ),
);
