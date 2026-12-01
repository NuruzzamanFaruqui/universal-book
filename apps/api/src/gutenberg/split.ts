import * as cheerio from 'cheerio';
import type { AnyNode, Element } from 'domhandler';
import { BACK_MATTER, FRONT_MATTER, countWords } from '../books/books.service';
import { ID_PREFIX } from './clean';
import type { TocEntry } from './fetch';

export type ChapterKind = 'FRONT_MATTER' | 'CHAPTER' | 'BACK_MATTER';

export interface SplitChapter {
  kind: ChapterKind;
  slug: string | null;
  title: string;
  html: string;
}

export interface Split {
  chapters: SplitChapter[];
  confidence: 'HIGH' | 'MEDIUM' | 'LOW';
  source: 'contents' | 'headings' | 'epub' | 'parts' | 'override';
  reasons: string[];
}

/** Manual corrections for one book, from gutenberg-overrides/<id>.json. */
export interface Override {
  chapters?: { anchor: string; title?: string; kind?: ChapterKind }[];
  /** false drops a cover that carries the source library's branding. */
  cover?: false;
}

interface Boundary {
  node: Element;
  title: string;
  kind?: ChapterKind;
}

const PART_WORDS = 5000;
const HEADING = 'h1, h2, h3, h4, h5, h6';

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const squash = (s: string) => s.replace(/\s+/g, ' ').trim();

/** Document order of every element, for sorting and comparing positions. */
function orderOf($: cheerio.CheerioAPI): Map<Element, number> {
  return new Map(($('body *').toArray() as Element[]).map((el, i) => [el, i]));
}

/** A heading's own words, without the pictures and captions inside it. */
function headingText($: cheerio.CheerioAPI, el: Element): string {
  const copy = $(el).clone();
  copy.find('.cb-caption, .cb-figure, img').remove();
  copy.find('br').replaceWith(' ');
  return squash(copy.text());
}

/**
 * Where a chapter really starts, given the element a contents entry points at:
 * the heading around or just after it, plus any picture directly above.
 */
function startOf($: cheerio.CheerioAPI, order: Map<Element, number>, headings: Element[], target: Element): Element {
  let start = $(target).closest(HEADING)[0] as Element | undefined;
  if (!start && !squash($(target).text())) {
    const at = order.get(target)!;
    start = headings.find((h) => order.get(h)! >= at && order.get(h)! - at <= 6);
  }
  let node = start ?? target;

  for (;;) {
    const prev = $(node).prev()[0] as Element | undefined;
    if (!prev) {
      // First thing inside a wrapper: step out so the wrapper moves with it.
      const parent = node.parent as Element | null;
      if (parent && parent.type === 'tag' && parent.name !== 'body' && $(parent).contents().filter((_, c) => c.type === 'text' && !!c.data.trim()).length === 0) {
        node = parent;
        continue;
      }
      return node;
    }
    const isPicture = $(prev).is('img, .cb-figure') || $(prev).find('img').length > 0;
    const isEmptyAnchor = !squash($(prev).text()) && $(prev).is('a, div, p, span') && $(prev).find('hr').length === 0;
    if ((isPicture && countWords($(prev).text()) <= 40) || isEmptyAnchor) node = prev;
    else return node;
  }
}

function contentsCandidates($: cheerio.CheerioAPI, order: Map<Element, number>, headings: Element[]): Boundary[] {
  const ids = new Map<string, Element>();
  for (const el of $('body [id]').toArray() as Element[]) ids.set($(el).attr('id')!, el);

  const clusters: { at: number; target: Element; title: string }[][] = [];
  let previous: Element | null = null;
  for (const link of $('body a[href^="#"]').toArray() as Element[]) {
    const id = $(link).attr('href')!.slice(1);
    const target = ids.get(id);
    const title = squash($(link).text());
    // Page numbers and footnote marks are not chapters.
    const isMinor = new RegExp(`^${ID_PREFIX}(page|pg_?\\d|fn|f\\d|footnote|note|linenote|fnanchor)`, 'i').test(id) || /^[[({]?\d{1,4}[\])}]$|^\*+$/.test(title);
    const at = order.get(link)!;
    // A contents entry points forwards.
    if (!target || isMinor || !title || order.get(target)! <= at) continue;
    // Entries of one list sit close together.
    if (!previous || at - order.get(previous)! > 12) clusters.push([]);
    clusters[clusters.length - 1].push({ at, target, title });
    previous = link;
  }

  for (const cluster of clusters) {
    const increasing = cluster.filter((e, i) => i === 0 || order.get(e.target)! >= order.get(cluster[i - 1].target)!);
    if (cluster.length < 3 || increasing.length / cluster.length < 0.9) continue;
    return increasing.map((e) => {
      const node = startOf($, order, headings, e.target);
      const heading = $(node).is(HEADING) ? node : ($(e.target).closest(HEADING)[0] as Element | undefined);
      return { node, title: (heading && headingText($, heading)) || e.title };
    });
  }
  return [];
}

function headingCandidates($: cheerio.CheerioAPI, order: Map<Element, number>, headings: Element[]): Boundary[] {
  for (const level of ['h2', 'h3', 'h1']) {
    const found = headings.filter((h) => h.name === level && headingText($, h));
    if (found.length >= 2) {
      return found.map((h) => ({ node: startOf($, order, headings, h), title: headingText($, h) }));
    }
  }
  return [];
}

/** EPUB titles, located in the HTML by text (its anchors do not match). */
function epubCandidates($: cheerio.CheerioAPI, order: Map<Element, number>, headings: Element[], toc: TocEntry[]): Boundary[] {
  const depths = [...new Set(toc.map((t) => t.depth))].sort((a, b) => a - b);
  // The shallowest level that actually divides the book.
  const depth = depths.find((d) => toc.filter((t) => t.depth <= d).length >= 3);
  if (depth === undefined) return [];

  const texts = headings.map((h) => norm($(h).text()));
  const out: Boundary[] = [];
  let from = 0;
  for (const entry of toc.filter((t) => t.depth <= depth)) {
    const wanted = norm(entry.title);
    if (!wanted) continue;
    const i = texts.findIndex((text, index) => index >= from && (text === wanted || (wanted.length > 6 && text.endsWith(wanted))));
    if (i < 0) continue;
    out.push({ node: startOf($, order, headings, headings[i]), title: headingText($, headings[i]) || entry.title });
    from = i + 1;
  }
  return out;
}

function unique(order: Map<Element, number>, boundaries: Boundary[]): Boundary[] {
  const seen = new Map<Element, Boundary>();
  for (const b of boundaries) if (!seen.has(b.node)) seen.set(b.node, b);
  return [...seen.values()].sort((a, b) => order.get(a.node)! - order.get(b.node)!);
}

/**
 * Cuts the document before each boundary. Wrapper elements that span a cut are
 * closed and re-opened, so every piece is well-formed. Returns one piece per
 * boundary, preceded by whatever comes before the first.
 */
export function cut($: cheerio.CheerioAPI, nodes: Element[]): string[] {
  const starts = new Set<AnyNode>(nodes);
  const containing = new Set<AnyNode>();
  for (const node of nodes) {
    for (let p = node.parent; p; p = p.parent) containing.add(p as AnyNode);
  }

  const walk = (parent: Element): string[] => {
    const pieces = [''];
    for (const child of parent.children as AnyNode[]) {
      if (starts.has(child)) pieces.push('');
      if (child.type === 'tag' && containing.has(child)) {
        const shell = $.html($(child).clone().empty());
        const open = shell.slice(0, shell.lastIndexOf('</'));
        walk(child).forEach((inner, i) => {
          if (i > 0) pieces.push('');
          if (inner.trim()) pieces[pieces.length - 1] += `${open}${inner}</${child.name}>`;
        });
      } else {
        pieces[pieces.length - 1] += $.html(child);
      }
    }
    return pieces;
  };

  return walk($('body')[0] as Element);
}

// Chinese and Japanese are written without spaces, so count their characters too.
const wordCount = (text: string) =>
  countWords(text) + Math.round((text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu)?.length ?? 0) / 2);
const wordsIn = (html: string) => wordCount(cheerio.load(html, null, false).text());

const ROMAN: Record<string, number> = { i: 1, v: 5, x: 10, l: 50, c: 100 };
function chapterNumber(title: string): number | null {
  const match = title.match(/^(?:chapter|chapitre|letter|book|part)?\s*\.?\s*([ivxlc]+|\d{1,3})\b[.:)\s—-]*/i);
  if (!match) return null;
  const raw = match[1].toLowerCase();
  if (/^\d+$/.test(raw)) return Number(raw);
  // A lone "I" starting a sentence-like title is the pronoun, not a numeral.
  if (raw === 'i' && /^i\s+\p{L}/iu.test(title)) return null;
  return [...raw].reduce((sum, c, i) => sum + (ROMAN[c] < (ROMAN[raw[i + 1]] ?? 0) ? -ROMAN[c] : ROMAN[c]), 0);
}

/** Share of numbered titles that follow on from the one before. Null when unnumbered. */
function numberingScore(boundaries: Boundary[]): number | null {
  const numbers = boundaries.map((b) => chapterNumber(b.title)).filter((n): n is number => n !== null);
  if (numbers.length < 3) return null;
  const ordered = numbers.filter((n, i) => i === 0 || n === numbers[i - 1] + 1 || n === 1).length;
  return (ordered / numbers.length) * Math.min(1, numbers.length / (boundaries.length * 0.7));
}

function matterOf(title: string): { kind: ChapterKind; slug: string | null } {
  const text = norm(title);
  const named = (list: { slug: string; title: string }[]) => list.find((m) => text.startsWith(norm(m.title)));
  const front = named(FRONT_MATTER);
  if (front) return { kind: 'FRONT_MATTER', slug: front.slug };
  if (/^(listof|illustrations|tableofcontents|etymology|extracts|transcribersnote)/.test(text)) return { kind: 'FRONT_MATTER', slug: null };
  const back = named(BACK_MATTER.filter((m) => m.slug !== 'conclusion'));
  if (back) return { kind: 'BACK_MATTER', slug: back.slug };
  if (/^(index|footnotes|notes|endnotes)$/.test(text)) return { kind: 'BACK_MATTER', slug: null };
  return { kind: 'CHAPTER', slug: null };
}

function toChapters($: cheerio.CheerioAPI, boundaries: Boundary[]): SplitChapter[] {
  const [lead, ...pieces] = cut($, boundaries.map((b) => b.node));
  const chapters: SplitChapter[] = [];
  let front = lead;
  let started = false;

  pieces.forEach((html, i) => {
    const boundary = boundaries[i];
    const matter = boundary.kind ? { kind: boundary.kind, slug: null } : matterOf(boundary.title);
    // Title-page headings before the first real chapter join the front matter.
    if (!started && matter.kind === 'CHAPTER' && !boundary.kind && chapterNumber(boundary.title) === null && wordsIn(html) < 60) {
      front += html;
      return;
    }
    if (matter.kind === 'CHAPTER') started = true;
    chapters.push({ ...matter, title: boundary.title.slice(0, 200), html });
  });

  if (front.trim()) chapters.unshift({ kind: 'FRONT_MATTER', slug: 'title-page', title: 'Front matter', html: front });

  // A slug names one section per book.
  const used = new Set<string>();
  for (const chapter of chapters) {
    if (chapter.slug && used.has(chapter.slug)) chapter.slug = null;
    if (chapter.slug) used.add(chapter.slug);
  }
  return chapters;
}

/** Last resort: equal-sized parts that never break a paragraph. */
function parts($: cheerio.CheerioAPI): Boundary[] {
  const out: Boundary[] = [];
  let words = PART_WORDS;
  for (const el of $('body p, body pre, body ul, body table, body .cb-stanza').toArray() as Element[]) {
    if ($(el).parents('p, ul, table, .cb-stanza').length) continue;
    if (words >= PART_WORDS) {
      out.push({ node: el, title: `Part ${out.length + 1}`, kind: 'CHAPTER' });
      words = 0;
    }
    words += wordCount($(el).text());
  }
  return out;
}

/**
 * Chooses chapter breaks from the contents page, the headings and the EPUB
 * contents: whichever agrees best with the others, numbers in order and gives
 * sensible lengths.
 */
export function split($: cheerio.CheerioAPI, toc: TocEntry[], override?: Override): Split {
  const order = orderOf($);
  const headings = $('body').find(HEADING).toArray() as Element[];

  if (override?.chapters) {
    const boundaries = override.chapters.map((entry) => {
      const target = $('body [id]').toArray().find((el) => $(el).attr('id') === ID_PREFIX + entry.anchor) as Element | undefined;
      if (!target) throw new Error(`Override anchor "${entry.anchor}" is not in the book`);
      return { node: startOf($, order, headings, target), title: entry.title ?? squash($(target).text()), kind: entry.kind };
    });
    return { chapters: toChapters($, unique(order, boundaries)), confidence: 'HIGH', source: 'override', reasons: ['Manual override'] };
  }

  const sources = (
    [
      ['contents', contentsCandidates($, order, headings)],
      ['headings', headingCandidates($, order, headings)],
      ['epub', epubCandidates($, order, headings, toc)],
    ] as const
  )
    .map(([name, found]) => ({ name, boundaries: unique(order, found) }))
    .filter((s) => s.boundaries.length >= 2);

  const scored = sources.map((source) => {
    const nodes = new Set(source.boundaries.map((b) => b.node));
    const others = sources.filter((s) => s !== source);
    const overlap = others.map((other) => {
      const shared = other.boundaries.filter((b) => nodes.has(b.node)).length;
      // A contents page that lists only the top level of the headings agrees
      // with them, so compare against the shorter list.
      return shared / Math.min(nodes.size, other.boundaries.length);
    });
    // The best-supporting source counts: one noisy source should not sink a good pair.
    const agreement = overlap.length ? Math.max(...overlap) : null;
    const lengths = cut($, source.boundaries.map((b) => b.node)).slice(1).map(wordsIn);
    const sensible = lengths.filter((n) => n >= 150 && n <= 60_000).length / lengths.length;
    // How much of the book the breaks reach; a list that covers one corner is no use.
    const longest = Math.max(...lengths) / Math.max(1, lengths.reduce((a, b) => a + b, 0));
    const balance = lengths.length >= 4 ? 1 - Math.max(0, longest - 0.3) : 1;
    const numbering = numberingScore(source.boundaries);
    const terms = [
      [agreement, 0.35],
      [numbering, 0.25],
      [sensible, 0.25],
      [balance, 0.15],
    ].filter((t): t is [number, number] => t[0] !== null);
    const score = terms.reduce((sum, [v, w]) => sum + v * w, 0) / terms.reduce((sum, [, w]) => sum + w, 0);
    return { ...source, score, agreement, sensible, numbering };
  });

  // Array order breaks ties in favour of the book's own contents page.
  const best = scored.reduce<(typeof scored)[number] | null>((a, b) => (!a || b.score > a.score + 0.01 ? b : a), null);

  if (!best) {
    const boundaries = parts($);
    return {
      chapters: toChapters($, boundaries),
      confidence: 'LOW',
      source: 'parts',
      reasons: ['No usable contents page, headings or EPUB contents'],
    };
  }

  const reasons = [
    `sources: ${scored.map((s) => `${s.name}=${s.boundaries.length} (${s.score.toFixed(2)})`).join(', ')}`,
  ];
  let confidence: Split['confidence'] = best.score >= 0.6 ? 'MEDIUM' : 'LOW';
  if (best.score >= 0.75 && (best.agreement ?? 0) >= 0.8 && best.sensible >= 0.7) confidence = 'HIGH';
  if (best.sensible < 0.7) reasons.push('many unusually short or long sections');
  if (best.agreement !== null && best.agreement < 0.5) reasons.push('sources disagree');
  if (best.numbering !== null && best.numbering < 0.8) reasons.push('chapter numbers out of order');

  return { chapters: toChapters($, best.boundaries), confidence, source: best.name, reasons };
}
