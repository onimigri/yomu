import { createContext, useContext, useEffect, useLayoutEffect, useState, type RefObject } from "react";

/** The main content scroll container, shared with virtualized lists. */
export const ScrollContext = createContext<HTMLElement | null>(null);

export function useScrollElement(): HTMLElement | null {
  return useContext(ScrollContext);
}

export function useElementWidth(ref: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width ?? 0;
      setWidth((prev) => (Math.abs(prev - w) > 0.5 ? w : prev));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return width;
}

/** Offset of `ref` from the top of the scroll container's content. */
export function useScrollMargin(ref: RefObject<HTMLElement | null>, scrollEl: HTMLElement | null, deps: unknown[]): number {
  const [margin, setMargin] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !scrollEl) return;
    const m = el.getBoundingClientRect().top - scrollEl.getBoundingClientRect().top + scrollEl.scrollTop;
    setMargin((prev) => (Math.abs(prev - m) > 0.5 ? m : prev));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scrollEl, ...deps]);
  return margin;
}

export function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}
