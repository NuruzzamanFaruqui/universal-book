'use client';

import { memo, useLayoutEffect, useMemo, useRef, type ReactNode } from 'react';
import BookCover from '@/components/covers/BookCover';
import type { ReaderBook } from '@/lib/reader-book';
import { COLUMN_GAP, flowStyle, type PageDims } from './usePagination';
import styles from './reader.module.css';

/** A place in the book: section, page within it, and that section's page count. */
export interface View { section: number; page: number; count: number }
export interface Turn { to: View; forward: boolean }

export const FLIP_MS = 550;

type Content =
  | { kind: 'none' } // no page at all: the desk beside a closed cover
  | { kind: 'blank' }
  | { kind: 'page'; section: number; page: number };

function contentAt(book: ReaderBook, v: View, side: 0 | 1, double: boolean): Content {
  const type = book.sections[v.section].type;
  if (type === 'cover') return double && side === 0 ? { kind: 'none' } : { kind: 'page', section: v.section, page: 0 };
  const page = v.page + side;
  return page < v.count ? { kind: 'page', section: v.section, page } : { kind: 'blank' };
}

/** One section's text. Memoised so turning a page only moves it. */
const Flow = memo(function Flow({ html, dims, page }: { html: string; dims: PageDims; page: number }) {
  // Visible copies carry no ids: only the hidden measuring copy does.
  const markup = useMemo(() => {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    doc.querySelectorAll('[id]').forEach((el) => el.removeAttribute('id'));
    return { __html: `<div dir="auto">${doc.body.innerHTML}</div>` };
  }, [html]);
  const ref = useRef<HTMLDivElement>(null);

  // Links on other pages are out of sight, so keep them out of the tab order.
  useLayoutEffect(() => {
    const flow = ref.current;
    if (!flow) return;
    const left = flow.parentElement!.getBoundingClientRect().left;
    flow.querySelectorAll('a[href]').forEach((a) => {
      const x = a.getBoundingClientRect().left - left;
      a.setAttribute('tabindex', x >= -1 && x < dims.textWidth ? '0' : '-1');
    });
  }, [page, dims, markup]);

  return (
    <div
      ref={ref}
      className={styles.flow}
      style={{ ...flowStyle(dims), transform: `translateX(${-page * (dims.textWidth + COLUMN_GAP)}px)` } as React.CSSProperties}
      dangerouslySetInnerHTML={markup}
    />
  );
});

interface FaceProps {
  book: ReaderBook;
  dims: PageDims;
  content: Content;
  end: ReactNode;
  className: string;
  inert: boolean;
}

function Face({ book, dims, content, end, className, inert }: FaceProps) {
  const section = content.kind === 'page' ? book.sections[content.section] : null;
  const ref = useRef<HTMLDivElement>(null);
  // React 18 does not know `inert`, so it is set by hand.
  useLayoutEffect(() => { ref.current?.toggleAttribute('inert', inert); }, [inert]);
  return (
    <div
      ref={ref}
      className={`${styles.face} ${className} ${content.kind === 'none' ? styles.none : ''}`}
      style={{ width: dims.width, height: dims.height }}
    >
      {section?.type === 'cover' && (
        book.coverUrl
          ? <BookCover url={book.coverUrl} title={book.title} className={styles.coverImage} />
          : <div className={styles.cover}><h1>{book.title}</h1><p>{book.author}</p></div>
      )}
      {section?.type === 'end' && end}
      {section?.type === 'text' && content.kind === 'page' && (
        <>
          <div
            className={styles.window}
            style={{ left: dims.margin, top: dims.margin, width: dims.textWidth, height: dims.textHeight }}
          >
            <Flow html={section.html()} dims={dims} page={content.page} />
          </div>
          {section.chapterId && <div className={styles.folio}>{content.page + 1}</div>}
        </>
      )}
    </div>
  );
}

interface Props {
  book: ReaderBook;
  dims: PageDims;
  view: View;
  turn: Turn | null;
  onTurned: () => void;
  end: ReactNode;
}

/**
 * The open book. Four faces stay mounted: the two lying flat and the two sides
 * of the turning leaf, which is hidden except during a turn.
 */
export default function PageSpread({ book, dims, view, turn, onTurned, end }: Props) {
  const leafRef = useRef<HTMLDivElement>(null);
  const done = useRef(onTurned);
  done.current = onTurned;

  useLayoutEffect(() => {
    if (!turn || !leafRef.current) return;
    const frames = [{ transform: 'rotateY(0deg)' }, { transform: 'rotateY(-180deg)' }];
    const animation = leafRef.current.animate(turn.forward ? frames : frames.reverse(), {
      duration: FLIP_MS,
      easing: 'cubic-bezier(.45,.05,.35,1)',
      fill: 'both',
    });
    animation.onfinish = () => done.current();
    return () => { animation.onfinish = null; animation.cancel(); };
  }, [turn]);

  const { double } = dims;
  const at = (v: View, side: 0 | 1) => contentAt(book, v, side, double);
  // `before` is the earlier of the two spreads, whichever way we are going.
  const before = turn ? (turn.forward ? view : turn.to) : view;
  const after = turn ? (turn.forward ? turn.to : view) : view;

  const left = at(before, 0);
  const right = double ? at(after, 1) : at(after, 0);
  const front = double ? at(before, 1) : at(before, 0);
  const back: Content = double ? at(after, 0) : { kind: 'blank' };
  const face = { book, dims, end, inert: !!turn };

  return (
    <div className={`${styles.book} ${turn ? styles.turning : ''}`} data-reader-book>
      {double && <Face {...face} content={left} className={`${styles.left} ${styles.resting}`} />}
      <Face {...face} content={right} className={`${styles.right} ${styles.resting}`} />
      <div
        ref={leafRef}
        className={styles.leaf}
        style={{ left: double ? dims.width : 0, width: dims.width, height: dims.height }}
        aria-hidden
      >
        <Face {...face} inert content={front} className={styles.right} />
        <Face {...face} inert content={back} className={`${styles.left} ${styles.back}`} />
      </div>
    </div>
  );
}
