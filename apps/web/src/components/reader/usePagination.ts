'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { ReaderSection } from '@/lib/reader-book';

export const COLUMN_GAP = 40;
const KEEP = 4;

export interface PageDims {
  double: boolean;
  /** Page size. */
  width: number;
  height: number;
  margin: number;
  textWidth: number;
  textHeight: number;
  fontSize: number;
}

/** Same shape as the approved mock-up: two pages when the stage is wide enough. */
export function pageDims(stageWidth: number, stageHeight: number, fontSize: number): PageDims {
  const aw = Math.max(stageWidth - 32, 200);
  const ah = Math.max(stageHeight - 16, 200);
  const double = aw > 760 && aw > ah;
  const room = double ? aw / 2 : aw;
  const height = Math.floor(Math.min(ah, room * 1.45));
  const width = Math.floor(Math.min(room, height * 0.72));
  const margin = Math.round(width * 0.11);
  return { double, width, height, margin, fontSize, textWidth: width - 2 * margin, textHeight: height - 2 * margin - 14 };
}

/** Applied to the measuring copy and every visible copy, so they break alike. */
export const flowStyle = (d: PageDims) => ({
  width: `${d.textWidth}px`,
  height: `${d.textHeight}px`,
  columnWidth: `${d.textWidth}px`,
  columnGap: `${COLUMN_GAP}px`,
  fontSize: `${d.fontSize}px`,
  '--page-height': `${d.textHeight}px`,
});

/**
 * Lays a section out in page-sized columns in a hidden host and counts them.
 * A few recent sections stay laid out; the rest are measured when needed.
 */
export function usePagination(
  stageRef: RefObject<HTMLElement>,
  hostRef: RefObject<HTMLElement>,
  sections: ReaderSection[],
  fontSize: number,
  flowClass: string,
) {
  const [dims, setDims] = useState<PageDims | null>(null);
  // Bumped when a late image or font changes the layout.
  const [version, setVersion] = useState(0);
  const nodes = useRef(new Map<number, HTMLElement>());

  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const update = () => setDims((old) => {
      const next = pageDims(stage.clientWidth, stage.clientHeight, fontSize);
      return old && JSON.stringify(old) === JSON.stringify(next) ? old : next;
    });
    update();
    const observer = new ResizeObserver(update);
    observer.observe(stage);
    return () => observer.disconnect();
  }, [stageRef, fontSize]);

  useEffect(() => {
    let live = true;
    document.fonts?.ready.then(() => { if (live) setVersion((v) => v + 1); });
    const map = nodes.current;
    return () => { live = false; map.forEach((n) => n.remove()); map.clear(); };
  }, [sections]);

  const nodeFor = useCallback((index: number, d: PageDims) => {
    let el = nodes.current.get(index);
    if (!el) {
      el = document.createElement('div');
      el.className = flowClass;
      el.innerHTML = `<div dir="auto">${sections[index].html()}</div>`;
      let timer: ReturnType<typeof setTimeout>;
      const changed = () => { clearTimeout(timer); timer = setTimeout(() => setVersion((v) => v + 1), 80); };
      el.querySelectorAll('img').forEach((img) => {
        if (img.complete) return;
        img.addEventListener('load', changed, { once: true });
        img.addEventListener('error', changed, { once: true });
      });
      hostRef.current?.append(el);
    }
    // Re-insert, so the least recently used is first out.
    nodes.current.delete(index);
    nodes.current.set(index, el);
    if (nodes.current.size > KEEP) {
      const [oldest, node] = nodes.current.entries().next().value as [number, HTMLElement];
      node.remove();
      nodes.current.delete(oldest);
    }
    for (const [k, v] of Object.entries(flowStyle(d))) {
      el.style.setProperty(k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`), v);
    }
    return el;
  }, [sections, hostRef, flowClass]);

  const countPages = useCallback((index: number, d: PageDims) => {
    if (sections[index].type !== 'text') return 1;
    return Math.max(1, Math.round((nodeFor(index, d).scrollWidth + COLUMN_GAP) / (d.textWidth + COLUMN_GAP)));
  }, [sections, nodeFor]);

  /** Which page of a section holds the element with this id. */
  const pageOfId = useCallback((index: number, id: string, d: PageDims) => {
    const flow = nodeFor(index, d);
    const target = flow.querySelector(`[id="${CSS.escape(id)}"]`);
    if (!target) return 0;
    const rect = target.getClientRects()[0] ?? target.getBoundingClientRect();
    const x = rect.left - flow.getBoundingClientRect().left;
    return Math.max(0, Math.floor((x + COLUMN_GAP / 2) / (d.textWidth + COLUMN_GAP)));
  }, [nodeFor]);

  return { dims, version, countPages, pageOfId };
}
