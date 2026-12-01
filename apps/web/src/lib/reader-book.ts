import { chapterHtml, escapeHtml } from './pdf-export';
import { bookSections, chapterLabel } from './published-book';

/** The parts of DOMPurify used here, so tests can supply a jsdom-backed one. */
export interface Purifier {
  sanitize(html: string, config: any): unknown;
}

export interface ReaderSection {
  key: string;
  type: 'cover' | 'text' | 'end';
  /** Set when this is a real chapter or matter section, so it can be saved. */
  chapterId?: string;
  isChapter: boolean;
  label: string;
  /** Text length, used to weight overall progress. Zero for cover and end. */
  weight: number;
  /** Unsanitised source. Only for looking up ids: never render it. */
  content: string;
  /** Sanitised HTML, produced on first use because classics run to megabytes. */
  html(): string;
}

export interface TocEntry {
  label: string;
  /** Index into sections, or null when the reader has no access. */
  section: number | null;
}

export interface ReaderBook {
  id: string;
  title: string;
  author: string;
  coverUrl?: string | null;
  hasAccess: boolean;
  price: number;
  sections: ReaderSection[];
  toc: TocEntry[];
}

const SANITISE = {
  USE_PROFILES: { html: true },
  FORBID_TAGS: ['style', 'form', 'input', 'button', 'textarea', 'select', 'iframe', 'svg', 'math', 'video', 'audio', 'dialog'],
  // `loading` goes because a lazy image would be measured at zero height.
  FORBID_ATTR: ['style', 'loading', 'tabindex', 'autofocus', 'contenteditable', 'accesskey', 'popover'],
  ALLOW_DATA_ATTR: false,
};

export function sanitise(content: string | null | undefined, purify: Purifier): string {
  return String(purify.sanitize(chapterHtml(content), SANITISE));
}

/** True when the first thing in the text is already a heading. */
const startsWithHeading = (html: string) =>
  /^(\s|&nbsp;|<(?!h[1-4]\b)[^>]*>)*<h[1-4]\b/i.test(html);

/** Turns the GET /marketplace/books/:id response into reading order. */
export function buildReaderBook(data: any, purify: Purifier): ReaderBook {
  const book = data.book;
  const imported = !!book.source;
  // Owners keep unwritten chapters; a locked one has null content for everyone else.
  const readable = (c: any) => data.hasAccess || !!c.content;

  const sections: ReaderSection[] = [];
  const toc: TocEntry[] = [];
  const add = (s: Omit<ReaderSection, 'html'>, make: () => string) => {
    let cached: string | undefined;
    sections.push({ ...s, html: () => (cached ??= make()) });
  };
  const fixed = { isChapter: false, weight: 0, content: '' };

  add({ ...fixed, key: 'cover', type: 'cover', label: 'Cover' }, () => '');
  add({ ...fixed, key: 'front', type: 'text', label: 'Contents' }, () =>
    `<div class="rd-title"><h1>${escapeHtml(book.title)}</h1>` +
    (book.subtitle ? `<p>${escapeHtml(book.subtitle)}</p>` : '') +
    `<p>${escapeHtml(book.user?.name || 'Anonymous')}</p></div>` +
    '<div class="rd-toc"><h2>Contents</h2>' +
    toc.map((t) => t.section === null
      ? `<p class="rd-locked">${escapeHtml(t.label)} (locked)</p>`
      : `<p><a href="#rd-section-${t.section}">${escapeHtml(t.label)}</a></p>`).join('') +
    '</div>');

  for (const c of bookSections(data)) {
    // Matter carries a kind; chapters in this response do not.
    const isChapter = !c.kind;
    const label = isChapter ? chapterLabel(data, c) : c.title;
    if (!readable(c)) { toc.push({ label, section: null }); continue; }
    toc.push({ label, section: sections.length });
    const content: string = c.content || '';
    add(
      { key: c.id, type: 'text', chapterId: c.id, isChapter, label, weight: content.length + 1, content },
      () => {
        const html = sanitise(content, purify);
        const body = html.trim() ? html : '<p class="rd-empty">This chapter has not been written yet.</p>';
        if (startsWithHeading(html)) return body;
        const heading = isChapter && !imported
          ? `<span class="rd-number">Chapter ${c.number}</span>${escapeHtml(c.title || '')}`
          : escapeHtml(label);
        return `<h2 class="rd-heading">${heading}</h2>${body}`;
      },
    );
  }

  add({ ...fixed, key: 'end', type: 'end', label: 'End' }, () => '');
  return {
    id: book.id,
    title: book.title,
    author: book.user?.name || 'Anonymous',
    coverUrl: book.coverUrl,
    hasAccess: !!data.hasAccess,
    price: data.price || 0,
    sections,
    toc,
  };
}

/** Overall progress, 0–100, weighted by text length. */
export function percentAt(sections: ReaderSection[], index: number, fraction: number): number {
  const total = sections.reduce((n, s) => n + s.weight, 0) || 1;
  const before = sections.slice(0, index).reduce((n, s) => n + s.weight, 0);
  return Math.round((100 * (before + sections[index].weight * fraction)) / total);
}
