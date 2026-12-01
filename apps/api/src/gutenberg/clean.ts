import * as cheerio from 'cheerio';
import sanitizeHtml from 'sanitize-html';
import { escapeHtml, strip } from '../books/books.service';

export const COVER_PATH = 'images/cover.jpg';
/** Every id from a book is prefixed so it cannot collide with the app's own. */
export const ID_PREFIX = 'b-';
const REFERENCE = /gutenberg|pgdp\.net|pglaf/i;
// Wording that only ever refers to the source library, never to the printer.
const CREDIT = /project\s+gutenberg|gutenberg\.org|pgdp\.net|pglaf|distributed\s+proofread/i;

export interface Cleaned {
  $: cheerio.CheerioAPI;
  /** The removed licence and notices, as plain paragraphs. */
  notice: string;
  /** Wording in the boilerplate that marks a work posted with permission. */
  permissionEvidence: string | null;
  referenceLeft: string | null;
  hasBoilerplate: boolean;
}

/** Maps a safe subset of a book's own styling to fixed class names. */
function classesFor(style: string): string[] {
  const out: string[] = [];
  for (const decl of style.split(';')) {
    const [prop, value = ''] = decl.split(':').map((s) => s.trim().toLowerCase());
    if (prop === 'text-align' && (value === 'center' || value === 'right')) out.push(`cb-${value}`);
    if (prop === 'float' && (value === 'left' || value === 'right')) out.push(`cb-float-${value}`);
    if (prop === 'font-style' && value === 'italic') out.push('cb-italic');
    if (prop === 'font-weight' && /^(bold|[6-9]00)/.test(value)) out.push('cb-bold');
    if (prop === 'font-variant' && value === 'small-caps') out.push('cb-smallcaps');
    if (prop === 'text-indent' && /^0[a-z%]*$/.test(value)) out.push('cb-noindent');
    if ((prop === 'margin-left' || prop === 'padding-left') && /^[1-9]/.test(value)) out.push('cb-indent');
    if (prop === 'white-space' && value.startsWith('pre')) out.push('cb-pre');
    if (prop === 'font-size' && /^(smaller|small|x-small|0?\.\d+r?em|[1-9]\d%)/.test(value)) out.push('cb-small');
  }
  return out;
}

const KNOWN_CLASSES: [RegExp, string][] = [
  [/^fig(center|left|right)?$|^figure$/i, 'cb-figure'],
  [/^figcenter$|^center(ed)?$|^c$/i, 'cb-center'],
  [/^figleft$/i, 'cb-float-left'],
  [/^figright$/i, 'cb-float-right'],
  [/caption/i, 'cb-caption'],
  [/^(letra|dropcap|drop-cap)$/i, 'cb-dropcap'],
  [/^(poem|poetry)(-container)?$/i, 'cb-poem'],
  [/^stanza$/i, 'cb-stanza'],
  [/^smcap$/i, 'cb-smallcaps'],
];

function mapStyles($: cheerio.CheerioAPI) {
  const css = $('style').text().replace(/\/\*[\s\S]*?\*\//g, '');
  const byClass = new Map<string, string[]>();
  for (const [, selectors, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    for (const selector of selectors.split(',')) {
      const name = selector.trim().match(/^[a-z0-9]*\.([A-Za-z0-9_-]+)$/)?.[1];
      if (name) byClass.set(name, [...(byClass.get(name) ?? []), ...classesFor(body)]);
    }
  }

  $('body [class], body [style]').each((_, el) => {
    const node = $(el);
    const mapped = new Set<string>(classesFor(node.attr('style') ?? ''));
    for (const name of (node.attr('class') ?? '').split(/\s+/).filter(Boolean)) {
      byClass.get(name)?.forEach((c) => mapped.add(c));
      for (const [pattern, to] of KNOWN_CLASSES) if (pattern.test(name)) mapped.add(to);
    }
    node.removeAttr('style');
    if (mapped.size) node.attr('class', [...mapped].join(' '));
    else node.removeAttr('class');
  });
}

/**
 * Parses a book and removes the source library's header, footer, licence and
 * credits, wherever they appear. The text of the work itself is left alone.
 */
export function clean(html: string): Cleaned {
  const $ = cheerio.load(html);

  const boilerplate = $('#pg-header, #pg-footer, .pg-boilerplate');
  const hasBoilerplate = boilerplate.length > 0;
  const notice = [...boilerplate.find('p, div, h2, h3, li')]
    // Leaf blocks only, so nested wrappers do not repeat their text.
    .filter((el) => $(el).children('p, div, h2, h3, li, ul').length === 0)
    .map((el) => strip($(el).text()))
    .filter(Boolean)
    .map((line) => `<p>${escapeHtml(line)}</p>`)
    .join('');
  // Only the book's own header is searched. The licence at the end of every book
  // talks about permission and copyright in general.
  const permissionEvidence =
    strip($('#pg-header').text()).match(
      /[^.]*(posted with (the )?permission|copyrighted Project Gutenberg|this (e-?book|book|work) is copyright)[^.]*/i,
    )?.[0] ?? null;
  boilerplate.remove();
  $('script, noscript, iframe, object, embed, form, link, meta').remove();

  // Page numbers keep their anchors, which the contents lists point at.
  $('.pagenum, .x-ebookmaker-pageno').each((_, el) => {
    const node = $(el);
    const anchors = node.find('[id]').addBack('[id]').toArray().map((a) => $(a).attr('id'));
    node.replaceWith(anchors.map((id) => `<a id="${escapeHtml(id!).replace(/"/g, '&quot;')}"></a>`).join(''));
  });

  mapStyles($);
  $('style').remove();

  // Production credits and transcriber notes that name the source library.
  $('body p, body div, body pre, body li, body td').each((_, el) => {
    const node = $(el);
    const text = node.text();
    if (text.length < 800 && CREDIT.test(text) && node.find('h1, h2, h3, img').length === 0) node.remove();
  });
  $('a[href]').each((_, el) => {
    if (REFERENCE.test($(el).attr('href') ?? '')) $(el).removeAttr('href');
  });

  // The cover is stored separately, so drop its copy from the text.
  $(`img[src="${COVER_PATH}"]`).remove();

  $('body [id]').each((_, el) => {
    $(el).attr('id', ID_PREFIX + $(el).attr('id'));
  });
  $('body a[name]').each((_, el) => {
    if (!$(el).attr('id')) $(el).attr('id', ID_PREFIX + $(el).attr('name'));
  });
  $('body a[href^="#"]').each((_, el) => {
    $(el).attr('href', '#' + ID_PREFIX + $(el).attr('href')!.slice(1));
  });

  const body = $('body').text();
  const at = body.search(REFERENCE);
  const referenceLeft = at < 0 ? null : strip(body.slice(Math.max(0, at - 80), at + 120));

  return { $, notice, permissionEvidence, referenceLeft, hasBoilerplate };
}

/**
 * Allowlist pass over one chapter. The reader renders chapter HTML directly, so
 * nothing outside this list may survive. `images` maps source paths to the URL
 * each image was stored at; any other image is dropped.
 */
export function sanitise(html: string, images: Map<string, string>): string {
  return sanitizeHtml(html, {
    allowedTags: [
      'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'div', 'span', 'br', 'hr', 'a', 'img', 'em', 'i', 'strong', 'b',
      'u', 's', 'small', 'big', 'sup', 'sub', 'blockquote', 'pre', 'code', 'cite', 'abbr', 'q', 'ul', 'ol', 'li',
      'dl', 'dt', 'dd', 'table', 'caption', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'figure', 'figcaption',
      'ruby', 'rt', 'rp',
    ],
    allowedAttributes: {
      '*': ['id', 'class', 'lang', 'dir'],
      a: ['href'],
      img: ['src', 'alt', 'width', 'height', 'loading'],
      td: ['colspan', 'rowspan'],
      th: ['colspan', 'rowspan'],
    },
    allowedClasses: { '*': ['cb-*'] },
    allowedSchemes: ['http', 'https'],
    allowProtocolRelative: false,
    transformTags: {
      a: (tagName, attribs) => {
        // Only links within the book survive.
        if (attribs.href && !attribs.href.startsWith('#')) delete attribs.href;
        return { tagName, attribs };
      },
      img: (tagName, attribs) => {
        const url = images.get(attribs.src);
        const out: Record<string, string> = { alt: attribs.alt ?? '', loading: 'lazy' };
        if (url) out.src = url;
        for (const key of ['width', 'height']) if (/^\d{1,4}$/.test(attribs[key] ?? '')) out[key] = attribs[key];
        for (const key of ['id', 'class']) if (attribs[key]) out[key] = attribs[key];
        return { tagName, attribs: out };
      },
    },
    exclusiveFilter: (frame) => frame.tag === 'img' && !frame.attribs.src,
  });
}
