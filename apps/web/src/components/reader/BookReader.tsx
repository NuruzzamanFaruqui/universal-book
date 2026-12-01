'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ReadingProgressApi, type ReadingPosition } from '@/lib/reading-progress';
import { percentAt, type ReaderBook } from '@/lib/reader-book';
import { findByAnchor } from '@/lib/published-book';
import PageSpread, { type Turn, type View } from './PageSpread';
import { usePagination } from './usePagination';
import styles from './reader.module.css';

const THEMES = ['paper', 'sepia', 'night'] as const;
const MIN_FONT = 11;
const MAX_FONT = 28;
const SAVE_DELAY_MS = 2000;
const PREFS_KEY = 'ub_reader_prefs';

export const localPositionKey = (bookId: string) => `ub_reader_pos_${bookId}`;

function readPrefs(): { font: number; theme: number } {
  try {
    const p = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
    return {
      font: p.font >= MIN_FONT && p.font <= MAX_FONT ? p.font : 15,
      theme: p.theme in THEMES ? p.theme : 0,
    };
  } catch {
    return { font: 15, theme: 0 };
  }
}

interface Props {
  book: ReaderBook;
  signedIn: boolean;
  initial: ReadingPosition | null;
}

export default function BookReader({ book, signedIn, initial }: Props) {
  const { sections } = book;
  const stageRef = useRef<HTMLElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLButtonElement>(null);
  const drawerRef = useRef<HTMLElement>(null);
  const [prefs, setPrefs] = useState(readPrefs);
  const [drawer, setDrawer] = useState(false);
  const [view, setView] = useState<View | null>(null);
  const [turn, setTurn] = useState<Turn | null>(null);
  const { dims, version, countPages, pageOfId } =
    usePagination(stageRef, hostRef, sections, prefs.font, styles.flow);

  // Where the reader is, independent of layout. Changed only by the reader
  // moving, so repeated resizing cannot make the position creep.
  const anchor = useRef<{ section: number; fraction: number }>((() => {
    const at = initial ? sections.findIndex((s) => s.chapterId === initial.chapterId) : -1;
    return at >= 0 ? { section: at, fraction: initial!.fraction } : { section: 0, fraction: 0 };
  })());

  const step = dims?.double ? 2 : 1;

  // Lay out (again) around the anchor. Ends any turn in progress.
  useLayoutEffect(() => {
    if (!dims) return;
    const { section, fraction } = anchor.current;
    const count = countPages(section, dims);
    let page = Math.min(count - 1, Math.floor(fraction * count + 1e-6));
    if (dims.double) page -= page % 2;
    setTurn(null);
    setView((v) => (v && v.section === section && v.page === page && v.count === count ? v : { section, page, count }));
  }, [dims, version, countPages]);

  // ── Saving ───────────────────────────────────────────────────────────────
  const pending = useRef<ReadingPosition | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>();

  const flush = useCallback(() => {
    clearTimeout(timer.current);
    const position = pending.current;
    if (!position) return;
    pending.current = null;
    if (signedIn) {
      ReadingProgressApi.savePosition(book.id, position).catch(() => {});
    } else {
      try { localStorage.setItem(localPositionKey(book.id), JSON.stringify(position)); } catch {}
    }
  }, [book.id, signedIn]);

  useEffect(() => {
    const onHide = () => { if (document.visibilityState === 'hidden') flush(); };
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', flush);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, [flush]);

  // ── Moving ───────────────────────────────────────────────────────────────
  const moveTo = (to: View) => {
    if (!view || turn) return;
    if (to.section === view.section && to.page === view.page) return;
    anchor.current = { section: to.section, fraction: to.page / to.count };
    const { chapterId } = sections[to.section];
    if (chapterId) {
      pending.current = { chapterId, fraction: to.page / to.count };
      clearTimeout(timer.current);
      timer.current = setTimeout(flush, SAVE_DELAY_MS);
    }
    const forward = to.section > view.section || (to.section === view.section && to.page > view.page);
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) setView(to);
    else setTurn({ to, forward });
  };

  const jump = (section: number, page = 0) => {
    if (!dims) return;
    setDrawer(false);
    const count = countPages(section, dims);
    const p = Math.min(page, count - 1);
    moveTo({ section, page: dims.double ? p - (p % 2) : p, count });
  };

  const turnPage = (dir: 1 | -1) => {
    if (!view || !dims || turn) return;
    const page = view.page + dir * step;
    if (page >= 0 && page < view.count) { moveTo({ ...view, page }); return; }
    const section = view.section + dir;
    if (section < 0 || section >= sections.length) return;
    // Reading on past the end is what marks a chapter read; jumping is not.
    const leaving = sections[view.section];
    if (dir > 0 && leaving.isChapter && leaving.chapterId && signedIn && book.hasAccess) {
      ReadingProgressApi.setChapterRead(book.id, leaving.chapterId, true).catch(() => {});
    }
    const count = countPages(section, dims);
    moveTo({ section, count, page: dir > 0 ? 0 : Math.floor((count - 1) / step) * step });
  };
  // Window listeners are attached once and always call the latest version.
  const turnRef = useRef(turnPage);
  turnRef.current = turnPage;
  const drawerOpen = useRef(false);
  drawerOpen.current = drawer;

  // Lay neighbours out ahead of time, once the page has settled.
  useEffect(() => {
    if (!view || !dims || turn) return;
    const t = setTimeout(() => {
      for (const s of [view.section - 1, view.section + 1]) if (sections[s]) countPages(s, dims);
    }, 250);
    return () => clearTimeout(t);
  }, [view, dims, turn, sections, countPages]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { setDrawer(false); return; }
      if (drawerOpen.current || e.metaKey || e.ctrlKey || e.altKey) return;
      // Space still presses a focused button.
      if (e.key === ' ' && (e.target as HTMLElement).closest?.('button, a')) return;
      const back = ['ArrowLeft', 'PageUp'].includes(e.key) || (e.key === ' ' && e.shiftKey);
      if (!back && !['ArrowRight', 'PageDown', ' '].includes(e.key)) return;
      e.preventDefault();
      turnRef.current(back ? -1 : 1);
    };

    // One two-finger swipe turns one page. What is left of the gesture,
    // momentum included, is ignored until it pauses, reverses or speeds up.
    let total = 0, locked = false, previous = 0, last = 0, turnedAt = 0;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || drawerOpen.current || Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return;
      e.preventDefault(); // otherwise a swipe also goes Back
      const now = performance.now();
      const d = e.deltaX * (e.deltaMode === 1 ? 16 : 1);
      if (now - last > 120) { total = 0; locked = false; }
      else if (locked && now - turnedAt > 600 && (d * previous < 0 || Math.abs(d) > Math.abs(previous) + 12)) {
        total = 0;
        locked = false;
      }
      last = now;
      previous = d;
      if (locked) return;
      total += d;
      if (Math.abs(total) < 40) return;
      turnRef.current(total > 0 ? 1 : -1);
      total = 0;
      locked = true;
      turnedAt = now;
    };

    window.addEventListener('keydown', onKey);
    window.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('wheel', onWheel);
    };
  }, []);

  const swipe = useRef<{ x: number; y: number; swiped: boolean }>({ x: 0, y: 0, swiped: false });
  const onPointerDown = (e: React.PointerEvent) => { swipe.current = { x: e.clientX, y: e.clientY, swiped: false }; };
  const onPointerUp = (e: React.PointerEvent) => {
    // Dragging a mouse selects text, so only touch and pen swipe.
    if (e.pointerType === 'mouse') return;
    const dx = e.clientX - swipe.current.x;
    if (Math.abs(dx) < 45 || Math.abs(dx) < Math.abs(e.clientY - swipe.current.y)) return;
    swipe.current.swiped = true;
    turnPage(dx < 0 ? 1 : -1);
  };

  const onClick = (e: React.MouseEvent) => {
    if (swipe.current.swiped) { e.preventDefault(); return; }
    const link = (e.target as HTMLElement).closest('a[href]');
    if (link) {
      const href = link.getAttribute('href')!;
      if (link.hasAttribute('data-app-link')) return;
      e.preventDefault();
      if (!href.startsWith('#')) { window.open(href, '_blank', 'noopener,noreferrer'); return; }
      const own = href.match(/^#rd-section-(\d+)$/);
      if (own) { jump(Number(own[1])); return; }
      const id = href.slice(1);
      const target = findByAnchor(sections, id);
      if (!target || !dims) return;
      const at = sections.indexOf(target);
      jump(at, pageOfId(at, id, dims));
      return;
    }
    if (window.getSelection()?.toString()) return;
    const box = stageRef.current?.querySelector('[data-reader-book]')?.getBoundingClientRect();
    if (!box) return;
    const x = (e.clientX - box.left) / box.width;
    if (x < 0.25) turnPage(-1);
    else if (x > 0.75) turnPage(1);
  };

  // ── Controls ─────────────────────────────────────────────────────────────
  const updatePrefs = (next: typeof prefs) => {
    setPrefs(next);
    try { localStorage.setItem(PREFS_KEY, JSON.stringify(next)); } catch {}
  };
  const setFont = (d: number) =>
    updatePrefs({ ...prefs, font: Math.min(MAX_FONT, Math.max(MIN_FONT, prefs.font + d)) });

  const wasOpen = useRef(false);
  useEffect(() => {
    if (drawer) drawerRef.current?.querySelector<HTMLElement>('[aria-current], button')?.focus();
    else if (wasOpen.current) menuRef.current?.focus();
    wasOpen.current = drawer;
  }, [drawer]);

  const toggleFullscreen = () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen?.().catch(() => {});
  };
  const close = () => {
    flush();
    window.close();
    // Browsers only let a script close some tabs; go back to the book if not.
    setTimeout(() => { window.location.href = `/books/${book.id}`; }, 150);
  };

  // While turning, describe where the reader is going.
  const shown = turn?.to ?? view;
  const section = shown ? sections[shown.section] : null;
  const percent = !shown || !section ? 0
    : section.type === 'end' ? 100
    : percentAt(sections, shown.section, shown.page / shown.count);
  const theme = THEMES[prefs.theme];

  const end = (
    <div className={styles.end}>
      {book.hasAccess ? (
        <>
          <h2>The End</h2>
          <p>You finished {book.title}.</p>
          <a data-app-link href={`/books/${book.id}`}>Back to the book page</a>
        </>
      ) : (
        <>
          <h2>Keep reading</h2>
          <p>You’ve reached the end of the free preview.</p>
          <a data-app-link href={`/books/${book.id}`}>
            {book.price === 0 ? 'Get this book for free' : `Buy this book for $${book.price.toFixed(2)}`}
          </a>
        </>
      )}
    </div>
  );

  return (
    <div className={styles.reader} data-theme={theme}>
      <header className={styles.bar}>
        <button ref={menuRef} onClick={() => setDrawer(true)} aria-expanded={drawer}>Contents</button>
        <span className={styles.title}>{book.title}</span>
        <button onClick={() => setFont(-1)} disabled={prefs.font <= MIN_FONT} aria-label="Smaller text">A−</button>
        <button onClick={() => setFont(1)} disabled={prefs.font >= MAX_FONT} aria-label="Larger text">A+</button>
        <button
          onClick={() => updatePrefs({ ...prefs, theme: (prefs.theme + 1) % THEMES.length })}
          aria-label={`Page colour: ${theme}`}
        >
          {theme[0].toUpperCase() + theme.slice(1)}
        </button>
        {typeof document !== 'undefined' && document.fullscreenEnabled && (
          <button onClick={toggleFullscreen} aria-label="Toggle full screen">Full</button>
        )}
        <button onClick={close} aria-label="Close reader">✕</button>
      </header>

      <main ref={stageRef} className={styles.stage} onPointerDown={onPointerDown} onPointerUp={onPointerUp} onClick={onClick}>
        {dims && view && (
          <PageSpread
            book={book}
            dims={dims}
            view={view}
            turn={turn}
            end={end}
            onTurned={() => { if (turn) { setView(turn.to); setTurn(null); } }}
          />
        )}
      </main>
      <div ref={hostRef} className={styles.measure} aria-hidden />

      <footer className={`${styles.bar} ${styles.foot}`}>
        <button onClick={() => turnPage(-1)} disabled={!shown || (shown.section === 0)} aria-label="Previous page">←</button>
        <span className={styles.where} aria-live="polite">
          {section?.chapterId ? `${section.label}, page ${shown!.page + 1} of ${shown!.count}` : section?.label}
        </span>
        <div className={styles.track}><span style={{ width: `${percent}%` }} /></div>
        <span>{percent}%</span>
        <button onClick={() => turnPage(1)} disabled={section?.type === 'end'} aria-label="Next page">→</button>
      </footer>

      {drawer && (
        <>
          <div className={styles.scrim} onClick={() => setDrawer(false)} />
          <nav ref={drawerRef} className={styles.drawer} aria-label="Contents">
            <h2>Contents</h2>
            <ul>
              {book.toc.map((t, i) => (
                <li key={i}>
                  <button
                    disabled={t.section === null}
                    aria-current={t.section !== null && t.section === shown?.section ? 'true' : undefined}
                    onClick={() => jump(t.section!)}
                  >
                    {t.label}{t.section === null && ' (locked)'}
                  </button>
                </li>
              ))}
            </ul>
            <button onClick={() => setDrawer(false)}>Close contents</button>
          </nav>
        </>
      )}
    </div>
  );
}
