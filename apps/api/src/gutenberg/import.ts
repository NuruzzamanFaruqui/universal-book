/**
 * Imports books from the library mirror as ordinary free books.
 *
 *   npm run gutenberg:import -- --ids 1342,84 [--dry-run] [--production]
 *
 * Images go wherever StorageService sends them: the bucket in GCS_BUCKET, or
 * apps/api/uploads when it is blank.
 */
import { createHash, randomBytes } from 'crypto';
import { promises as fs } from 'fs';
import { homedir } from 'os';
import { join } from 'path';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import * as bcrypt from 'bcryptjs';
import { RuntimeConfigModule } from '../config/runtime-config.module';
import { PrismaModule } from '../prisma.module';
import { PrismaService } from '../prisma.service';
import { StorageModule } from '../storage/storage.module';
import { StorageService } from '../storage/storage.service';
import { sniffImage } from '../users/users.service';
import { COVER_PATH } from './clean';
import { CLASSICS_EMAIL } from './classics';
import { Converted, authorsOf, convert, finish, genreOf, rightsOf } from './convert';
import { Metadata, fetchFile, parseEpubToc, parseRdf } from './fetch';
import type { Override } from './split';

/** Bump when conversion changes, so unchanged books are rebuilt. */
const IMPORTER_VERSION = 3;
const REPORT_DIR = process.env.GUTENBERG_REPORTS || join(homedir(), 'universal-book-reports');
const OVERRIDE_DIR = join(process.cwd(), 'gutenberg-overrides');

@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true }), PrismaModule, RuntimeConfigModule, StorageModule],
})
class ImportModule {}

interface Source {
  id: number;
  meta: Metadata;
  converted: Converted;
  cover: Buffer | null;
  hash: string;
}

async function readOverride(id: number): Promise<Override | undefined> {
  try {
    return JSON.parse(await fs.readFile(join(OVERRIDE_DIR, `${id}.json`), 'utf8'));
  } catch (err: any) {
    if (err.code === 'ENOENT') return undefined;
    throw err;
  }
}

async function load(id: number): Promise<Source> {
  const html = await fetchFile(id, `pg${id}-images.html`);
  const rdf = await fetchFile(id, `pg${id}.rdf`);
  if (!html || !rdf) throw new Error('No HTML edition or metadata');
  const epub = await fetchFile(id, `pg${id}.epub`);
  const toc = epub ? parseEpubToc(epub) : [];
  const meta = parseRdf(rdf.toString('utf8'));
  const override = await readOverride(id);
  // Books without a cover of their own get one generated with the source
  // library's name on it, so the sized copy is used only when a real one exists.
  const original = override?.cover === false ? null : await fetchFile(id, COVER_PATH);
  const cover = original ? ((await fetchFile(id, `pg${id}.cover.medium.jpg`)) ?? original) : null;
  const hash = createHash('sha256')
    .update(String(IMPORTER_VERSION))
    .update(html)
    .update(JSON.stringify([meta, toc, override ?? null]))
    .digest('hex');
  return { id, meta, converted: convert(html.toString('utf8'), meta, toc, override), cover, hash };
}

/** Stores one image under a name derived from its content. Null when it is not a safe image. */
async function store(storage: StorageService, id: number, data: Buffer): Promise<string | null> {
  const type = sniffImage(data);
  if (!type) return null;
  const name = createHash('sha256').update(data).digest('hex').slice(0, 16);
  const origin = `http://localhost:${process.env.PORT || 8080}`;
  return storage.uploadPublic(`classics/${id}/${name}.${type.ext}`, data, type.contentType, origin);
}

async function classicsUser(prisma: PrismaService) {
  return prisma.user.upsert({
    where: { email: CLASSICS_EMAIL },
    update: {},
    create: {
      email: CLASSICS_EMAIL,
      name: 'Classics',
      bio: 'Classic works from the public domain, free to read.',
      // Nobody knows this password, so nobody can sign in as the library.
      passwordHash: await bcrypt.hash(randomBytes(48).toString('hex'), 12),
    },
  });
}

async function save(prisma: PrismaService, storage: StorageService, source: Source): Promise<string> {
  const { id, meta, converted, cover, hash } = source;
  const existing = await prisma.bookSource.findUnique({
    where: { sourceId: id },
    include: { book: { select: { coverUrl: true } } },
  });
  if (existing?.sourceHash === hash) return 'unchanged';

  const images = new Map<string, string>();
  const problems = [...converted.problems];
  for (const path of new Set(converted.imagePaths)) {
    // Only files inside the book's own image folder are ever requested.
    const data = /^images\/[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(path) ? await fetchFile(id, path) : null;
    if (!data) {
      problems.push(`Missing image ${path}`);
      continue;
    }
    const url = await store(storage, id, data);
    if (url) images.set(path, url);
    else converted.flags.push({ reason: 'IMAGE_DROPPED', severity: 'LOW', evidence: path });
  }
  const coverUrl = cover ? await store(storage, id, cover) : null;
  const chapters = finish(converted, images);
  const user = await classicsUser(prisma);

  const bookData = {
    title: meta.title.slice(0, 300),
    synopsis: meta.subjects.slice(0, 6).join(' · ') || null,
    genre: genreOf(meta.subjects),
    tone: 'Classic',
    language: new Intl.DisplayNames(['en'], { type: 'language' }).of(meta.language) ?? meta.language,
    status: 'COMPLETE' as const,
    // The source text carries its own numbering.
    numbering: 'NONE' as const,
    coverUrl,
    userId: user.id,
  };
  const sourceData = {
    authors: authorsOf(meta.contributors),
    rights: rightsOf(meta.rights),
    sourceHash: hash,
    notice: converted.notice,
    report: {
      flags: converted.flags,
      confidence: converted.confidence,
      splitSource: converted.source,
      reasons: converted.reasons,
      problems,
    } as any,
  };
  const isPublic = problems.length === 0;

  const counters = { FRONT_MATTER: 0, CHAPTER: 0, BACK_MATTER: 0 };
  const rows = chapters.map((c) => ({
    kind: c.kind,
    slug: c.slug,
    number: ++counters[c.kind],
    title: c.title,
    content: c.html,
  }));

  await prisma.$transaction(
    async (tx) => {
      if (!existing) {
        await tx.book.create({
          data: {
            ...bookData,
            chapters: { create: rows },
            source: { create: { ...sourceData, sourceId: id } },
            published: { create: { price: 0, isPublic } },
          },
        });
        return;
      }
      const bookId = existing.bookId;
      await tx.book.update({ where: { id: bookId }, data: bookData });
      await tx.bookSource.update({ where: { bookId }, data: sourceData });
      await tx.publishedBook.update({ where: { bookId }, data: { isPublic } });
      // Chapters are updated in place, matched by position, so that reading
      // progress survives a re-import.
      const old = await tx.chapter.findMany({ where: { bookId }, select: { id: true, kind: true, number: true } });
      const oldIds = new Map(old.map((c) => [`${c.kind}:${c.number}`, c.id]));
      await tx.chapter.updateMany({ where: { bookId }, data: { slug: null } });
      for (const row of rows) {
        const key = `${row.kind}:${row.number}`;
        const chapterId = oldIds.get(key);
        oldIds.delete(key);
        if (chapterId) await tx.chapter.update({ where: { id: chapterId }, data: row });
        else await tx.chapter.create({ data: { ...row, bookId } });
      }
      await tx.chapter.deleteMany({ where: { id: { in: [...oldIds.values()] } } });
    },
    { timeout: 120_000 },
  );

  // A replaced cover would otherwise stay public in the bucket.
  const oldCover = existing?.book.coverUrl;
  if (oldCover && oldCover !== coverUrl && ![...images.values()].includes(oldCover)) {
    await storage.deleteByUrl(oldCover, `classics/${id}/`);
  }

  return `${existing ? 'updated' : 'imported'}${isPublic ? '' : ' (HIDDEN: ' + problems.join('; ') + ')'}`;
}

const csv = (rows: (string | number)[][]) =>
  rows
    .map((row) =>
      row
        // A leading =, +, - or @ would be run as a formula by a spreadsheet.
        .map((v) => String(v).replace(/^[=+\-@]/, "'$&"))
        .map((v) => `"${v.replace(/"/g, '""')}"`)
        .join(','),
    )
    .join('\n') + '\n';

/** Rewrites both review lists from everything imported so far. */
async function writeReports(prisma: PrismaService) {
  const sources = await prisma.bookSource.findMany({
    include: { book: { select: { title: true } } },
    orderBy: { sourceId: 'asc' },
  });
  const copyright: (string | number)[][] = [['id', 'title', 'authors', 'severity', 'reason', 'evidence', 'url']];
  const chapters: (string | number)[][] = [['id', 'title', 'confidence', 'split_by', 'reasons', 'problems']];
  for (const s of sources) {
    const report = s.report as any;
    const url = `https://gutenberg.pglaf.org/cache/epub/${s.sourceId}/`;
    for (const f of report.flags) {
      copyright.push([s.sourceId, s.book.title, s.authors.join('; '), f.severity, f.reason, f.evidence, url]);
    }
    if (report.confidence === 'LOW' || report.problems.length) {
      chapters.push([s.sourceId, s.book.title, report.confidence, report.splitSource, report.reasons.join('; '), report.problems.join('; ')]);
    }
  }
  await fs.mkdir(REPORT_DIR, { recursive: true });
  await fs.writeFile(join(REPORT_DIR, 'copyright-review.csv'), csv(copyright));
  await fs.writeFile(join(REPORT_DIR, 'chapter-review.csv'), csv(chapters));
  console.log(`Reports written to ${REPORT_DIR}`);
}

function describe({ id, meta, converted }: Source) {
  const count = (kind: string) => converted.chapters.filter((c) => c.kind === kind).length;
  console.log(
    `#${id} ${meta.title.slice(0, 60)} | ${converted.source}/${converted.confidence} | ` +
      `${count('FRONT_MATTER')} front, ${count('CHAPTER')} chapters, ${count('BACK_MATTER')} back | ` +
      `${converted.imagePaths.length} images | ${converted.flags.length} flags` +
      (converted.problems.length ? ` | PROBLEMS: ${converted.problems.join('; ')}` : ''),
  );
}

async function main() {
  const args = process.argv.slice(2);
  const list = args[args.indexOf('--ids') + 1];
  const ids = args.includes('--ids') ? (list ?? '').split(',').map(Number) : [];
  if (!ids.length || ids.some((id) => !Number.isInteger(id) || id < 1)) {
    throw new Error('Usage: gutenberg:import -- --ids 1342,84 [--dry-run] [--production]');
  }
  const dryRun = args.includes('--dry-run');

  const app = dryRun ? null : await NestFactory.createApplicationContext(ImportModule, { logger: ['error', 'warn'] });
  const prisma = app?.get(PrismaService);
  const local = /(@|\/\/)(localhost|127\.0\.0\.1)(:|\/)/.test(process.env.DATABASE_URL ?? '');
  if (app && !local && !args.includes('--production')) {
    await app.close();
    throw new Error('DATABASE_URL is not local. Pass --production to import into it.');
  }

  let failed = 0;
  for (const id of ids) {
    try {
      const source = await load(id);
      describe(source);
      if (app) console.log(`   ${await save(prisma!, app.get(StorageService), source)}`);
      else console.log(`   ${source.converted.chapters.slice(0, 8).map((c) => c.title.slice(0, 30)).join(' / ')}`);
    } catch (err: any) {
      // One bad book never stops the run.
      failed++;
      console.error(`#${id} FAILED: ${err?.message ?? err}`);
    }
  }

  if (app) {
    await writeReports(prisma!);
    await app.close();
  }
  if (failed) process.exitCode = 1;
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err.message ?? err);
    process.exitCode = 1;
  });
}
