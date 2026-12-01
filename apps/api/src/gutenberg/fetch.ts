import { promises as fs } from 'fs';
import { homedir } from 'os';
import { dirname, join } from 'path';
import * as cheerio from 'cheerio';
import { strFromU8, unzipSync } from 'fflate';

/** Mirror of the library. Only numeric book ids are ever turned into URLs. */
const BASE_URL = 'https://gutenberg.pglaf.org/cache/epub';
const USER_AGENT = 'library-importer/1.0';
const DELAY_MS = 250;

// Outside the repo, which lives in a synced folder.
export const CACHE_DIR = process.env.GUTENBERG_CACHE || join(homedir(), '.cache', 'universal-book-gutenberg');

export interface Contributor {
  name: string;
  role: string;
  death: number | null;
}

export interface Metadata {
  title: string;
  rights: string;
  language: string;
  subjects: string[];
  contributors: Contributor[];
}

export interface TocEntry {
  title: string;
  depth: number;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** One file of one book, from the local cache or the mirror. Null when it does not exist. */
export async function fetchFile(id: number, name: string): Promise<Buffer | null> {
  // `name` can come from a book's own markup, so it may not leave the book's folder.
  if (!Number.isInteger(id) || id < 1 || !/^(images\/)?[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(name)) {
    throw new Error(`Refusing to fetch "${name}" for book ${id}`);
  }
  const cached = join(CACHE_DIR, String(id), name);
  try {
    return await fs.readFile(cached);
  } catch {
    // Not cached yet.
  }

  for (let attempt = 1; ; attempt++) {
    await sleep(DELAY_MS);
    let status = 0;
    let retryAfter = 0;
    try {
      const res = await fetch(`${BASE_URL}/${id}/${name}`, {
        headers: { 'User-Agent': USER_AGENT },
        signal: AbortSignal.timeout(60_000),
      });
      if (res.status === 404) return null;
      if (res.ok) {
        const data = Buffer.from(await res.arrayBuffer());
        await fs.mkdir(dirname(cached), { recursive: true });
        await fs.writeFile(`${cached}.part`, data);
        await fs.rename(`${cached}.part`, cached);
        return data;
      }
      status = res.status;
      retryAfter = Number(res.headers.get('retry-after')) || 0;
    } catch (err) {
      if (attempt >= 4) throw err;
    }
    // A long Retry-After is a request to stop, not to wait it out.
    if (attempt >= 4 || retryAfter > 120) {
      throw new Error(`Fetching ${id}/${name} failed (HTTP ${status})`);
    }
    await sleep(Math.max(retryAfter * 1000, 2000 * attempt));
  }
}

const ROLES: Record<string, string> = {
  'dcterms\\:creator': 'author',
  'marcrel\\:aut': 'author',
  'marcrel\\:trl': 'translator',
  'marcrel\\:ill': 'illustrator',
  'marcrel\\:edt': 'editor',
};

export function parseRdf(xml: string): Metadata {
  const $ = cheerio.load(xml, { xmlMode: true });
  const contributors: Contributor[] = [];
  for (const [selector, role] of Object.entries(ROLES)) {
    $(`${selector} pgterms\\:agent`).each((_, el) => {
      const name = $(el).find('pgterms\\:name').first().text().trim();
      const death = parseInt($(el).find('pgterms\\:deathdate').first().text(), 10);
      if (name) contributors.push({ name, role, death: Number.isNaN(death) ? null : death });
    });
  }
  return {
    title: $('dcterms\\:title').first().text().replace(/\s+/g, ' ').trim(),
    rights: $('dcterms\\:rights').first().text().trim(),
    language: $('dcterms\\:language rdf\\:value').first().text().trim() || 'en',
    subjects: [...$('dcterms\\:subject rdf\\:value, pgterms\\:bookshelf rdf\\:value')]
      .map((el) => $(el).text().trim())
      // Library of Congress class letters ("PR") are not subjects.
      .filter((s) => s.length > 3),
    contributors,
  };
}

/** The EPUB's table of contents, flattened in reading order. */
export function parseEpubToc(epub: Buffer): TocEntry[] {
  const files = unzipSync(new Uint8Array(epub), { filter: (f) => f.name.endsWith('.ncx') });
  const ncx = Object.values(files)[0];
  if (!ncx) return [];
  const $ = cheerio.load(strFromU8(ncx), { xmlMode: true });
  return [...$('navPoint')].map((el) => ({
    title: $(el).children('navLabel').text().replace(/\s+/g, ' ').trim(),
    depth: $(el).parents('navPoint').length,
  }));
}
