import * as cheerio from 'cheerio';
import { clean, sanitise } from './clean';
import { Override, Split, split } from './split';
import type { Contributor, Metadata, TocEntry } from './fetch';

const PUBLIC_DOMAIN = /^public domain in the usa/i;
/** Authors who died from this year on may still be in copyright in Australia. */
const AU_CUTOFF = 1955;

export interface Flag {
  reason: string;
  severity: 'HIGH' | 'MEDIUM' | 'LOW';
  evidence: string;
}

export interface Converted extends Split {
  /** Source image paths, in the order they appear. */
  imagePaths: string[];
  notice: string | null;
  flags: Flag[];
  /** Why the book must not be shown to readers. Empty when it is fine. */
  problems: string[];
}

export function rightsOf(rights: string): 'PUBLIC_DOMAIN' | 'COPYRIGHTED' | 'UNKNOWN' {
  if (PUBLIC_DOMAIN.test(rights)) return 'PUBLIC_DOMAIN';
  return /copyright/i.test(rights) ? 'COPYRIGHTED' : 'UNKNOWN';
}

/** "Doyle, Arthur Conan, Sir" → "Arthur Conan Doyle" */
export function displayName(name: string): string {
  const [last, first] = name.split(',').map((s) => s.trim());
  return first && !/^\d/.test(first) ? `${first.replace(/\s*\(.*?\)/g, '')} ${last}` : last;
}

export function authorsOf(contributors: Contributor[]): string[] {
  const authors = contributors.filter((c) => c.role === 'author');
  const credited = authors.length ? authors : contributors.filter((c) => c.role === 'editor');
  return credited.length ? credited.map((c) => displayName(c.name)) : ['Unknown author'];
}

const GENRES: [RegExp, string][] = [
  [/poetry|poems/i, 'Poetry'],
  [/science fiction/i, 'Sci-Fi'],
  [/fantasy|fairy tales/i, 'Fantasy'],
  [/detective|mystery/i, 'Mystery'],
  [/horror|ghost stories|gothic/i, 'Horror'],
  [/thriller|spy stories/i, 'Thriller'],
  [/love stories|romance/i, 'Romance'],
  [/fiction|novels|drama/i, 'Literary Fiction'],
  [/biograph/i, 'Biography'],
  [/cook/i, 'Cooking'],
  [/travel|voyages/i, 'Travel'],
  [/philosoph/i, 'Philosophy'],
  [/psycholog/i, 'Psychology'],
  [/histor/i, 'History'],
  [/technolog|computer|engineering/i, 'Technology'],
  [/science|mathemat/i, 'Science'],
  [/education/i, 'Education'],
  [/health|medic/i, 'Health'],
];

/** Fits a book's subjects to the genres the app already offers. */
export function genreOf(subjects: string[]): string {
  const text = subjects.join('; ');
  return GENRES.find(([pattern]) => pattern.test(text))?.[1] ?? 'Literary Fiction';
}

const textOf = (html: string) => cheerio.load(html, null, false).text().replace(/\s+/g, '');
const imageSources = (html: string) => {
  const $ = cheerio.load(html, null, false);
  return $('img').toArray().map((el) => $(el).attr('src') ?? '');
};

/**
 * Turns one source book into chapters ready to store, apart from the image
 * URLs, which are applied by `finish`. Does no I/O.
 */
export function convert(html: string, meta: Metadata, toc: TocEntry[], override?: Override): Converted {
  const cleaned = clean(html);
  const body = cleaned.$('body').html() ?? '';
  const result = split(cleaned.$, toc, override);

  const problems: string[] = [];
  if (!cleaned.hasBoilerplate) problems.push('Source header and footer not found');
  if (!result.chapters.length) problems.push('No content');
  const joined = result.chapters.map((c) => c.html).join('');
  if (textOf(joined) !== textOf(body)) problems.push('Text changed or reordered by chapter splitting');
  const imagePaths = imageSources(body);
  if (imageSources(joined).join('|') !== imagePaths.join('|')) problems.push('Images changed or reordered by chapter splitting');

  const flags: Flag[] = [];
  const flag = (reason: string, severity: Flag['severity'], evidence: string) => flags.push({ reason, severity, evidence });
  const rights = rightsOf(meta.rights);
  if (rights === 'COPYRIGHTED') flag('COPYRIGHTED', 'HIGH', meta.rights);
  if (rights === 'UNKNOWN') flag('RIGHTS_UNKNOWN', 'MEDIUM', meta.rights || 'no rights field');
  if (cleaned.permissionEvidence) flag('NOTICE_IN_TEXT', 'HIGH', cleaned.permissionEvidence);
  for (const c of meta.contributors) {
    if (c.death === null) flag('DATES_UNKNOWN', 'LOW', `${c.name} (${c.role})`);
    else if (c.death >= AU_CUTOFF) flag('AU_RISK', 'MEDIUM', `${c.name} (${c.role}) died ${c.death}`);
  }
  if (cleaned.referenceLeft) flag('REFERENCE_LEFT', 'LOW', cleaned.referenceLeft);
  if (/^(the )?(index of the )?project gutenberg\b|gutenberg works of/i.test(meta.title)) {
    flag('SOURCE_INDEX', 'LOW', meta.title);
    problems.push('An index of the source library, not a book');
  }

  // A protected work keeps its notice, shown beside the book rather than in it.
  const protectedWork = rights !== 'PUBLIC_DOMAIN' || !!cleaned.permissionEvidence;

  return { ...result, imagePaths, notice: protectedWork ? cleaned.notice : null, flags, problems };
}

/** Applies stored image URLs and the security allowlist to every chapter. */
export function finish(converted: Converted, images: Map<string, string>) {
  return converted.chapters.map((chapter) => ({ ...chapter, html: sanitise(chapter.html, images) }));
}
