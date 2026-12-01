import * as cheerio from 'cheerio';
import { sanitise } from './clean';
import { authorsOf, convert, displayName, finish, genreOf } from './convert';
import { Metadata, fetchFile } from './fetch';

const meta = (over: Partial<Metadata> = {}): Metadata => ({
  title: 'A Test Book',
  rights: 'Public domain in the USA.',
  language: 'en',
  subjects: ['England -- Fiction'],
  contributors: [{ name: 'Austen, Jane', role: 'author', death: 1817 }],
  ...over,
});

const prose = (word: string) => `<p>${`${word} `.repeat(200)}</p>`;

const book = (body: string, licence = 'Licence text.', header = '') => `<html><head><style>
  .mid { text-align: center; position: fixed }
</style></head><body>
<header class="pg-boilerplate" id="pg-header"><h2>The Project Gutenberg eBook of A Test Book</h2><p>${header}</p></header>
<p>Produced by volunteers at https://www.pgdp.net</p>
${body}
<footer class="pg-boilerplate" id="pg-footer"><p>${licence}</p></footer>
</body></html>`;

const novel = book(`
<h1>A Test Book</h1>
<p class="toc"><a href="#c1">I.</a><br><a href="#c2">II.</a><br><a href="#c3">III.</a></p>
<div class="chapter"><h2><a id="c1"></a>CHAPTER I.</h2>${prose('one')}<p class="mid">The end of one.</p></div>
<div class="wrap">
<div class="figcenter"><img src="images/before.jpg" width="40" height="60" alt="A picture"></div>
<h2><a id="c2"></a>CHAPTER II.</h2>${prose('two')}
<h2><a id="c3"></a><img src="images/inside.jpg" alt=""><span class="caption">A caption</span><br>CHAPTER III.</h2>${prose('three')}
</div>`);

const chapterText = (html: string) => cheerio.load(html, null, false).text();

describe('convert', () => {
  const result = convert(novel, meta(), []);
  const chapters = result.chapters.filter((c) => c.kind === 'CHAPTER');

  it('splits on the contents page and headings', () => {
    expect(chapters.map((c) => c.title)).toEqual(['CHAPTER I.', 'CHAPTER II.', 'CHAPTER III.']);
    expect(result.problems).toEqual([]);
  });

  it('removes the header, footer, licence and credits from every chapter', () => {
    const all = result.chapters.map((c) => c.html).join('');
    expect(all).not.toMatch(/gutenberg|pgdp|Licence text/i);
    expect(result.notice).toBeNull();
  });

  it('keeps each picture with the chapter it belongs to', () => {
    expect(chapters[0].html).not.toContain('before.jpg');
    expect(chapters[1].html).toContain('before.jpg');
    expect(chapters[2].html).toContain('inside.jpg');
    expect(chapters[2].title).toBe('CHAPTER III.');
    expect(result.imagePaths).toEqual(['images/before.jpg', 'images/inside.jpg']);
  });

  it('points images at storage and maps safe styling only', () => {
    const images = new Map([['images/before.jpg', 'https://storage.example/a.jpg']]);
    const done = finish(result, images).filter((c) => c.kind === 'CHAPTER');
    expect(done[1].html).toContain('src="https://storage.example/a.jpg"');
    expect(done[2].html).not.toContain('<img');
    expect(done[0].html).toContain('class="cb-center"');
    expect(done[0].html).not.toContain('position');
  });

  it('keeps the notice of a protected work beside the book and flags it', () => {
    const protectedBook = convert(
      book(`<h2>One</h2>${prose('a')}<h2>Two</h2>${prose('b')}`, 'Licence text.', 'This is posted with the permission of the copyright holder.'),
      meta({ rights: 'Copyrighted. Read the copyright notice inside this book.' }),
      [],
    );
    expect(protectedBook.notice).toContain('posted with the permission');
    expect(protectedBook.chapters.map((c) => c.html).join('')).not.toContain('permission of the copyright');
    expect(protectedBook.flags.map((f) => f.reason)).toEqual(expect.arrayContaining(['COPYRIGHTED', 'NOTICE_IN_TEXT']));
  });

  it('ignores the permission wording in the standard licence', () => {
    const standard = 'If a work does not contain a notice indicating that it is posted with permission of the copyright holder, it can be copied.';
    const result = convert(book(`<h2>One</h2>${prose('a')}<h2>Two</h2>${prose('b')}`, standard), meta(), []);
    expect(result.flags).toEqual([]);
    expect(result.notice).toBeNull();
  });

  it('flags authors who may still be in copyright in Australia', () => {
    const flagged = convert(novel, meta({ contributors: [{ name: 'New, Author', role: 'author', death: 1990 }] }), []);
    expect(flagged.flags).toEqual([expect.objectContaining({ reason: 'AU_RISK', severity: 'MEDIUM' })]);
  });

  it('falls back to parts when there is nothing to split on', () => {
    const plain = convert(book(prose('x').repeat(60)), meta(), []);
    expect(plain.source).toBe('parts');
    expect(plain.confidence).toBe('LOW');
    expect(plain.chapters.filter((c) => c.kind === 'CHAPTER').length).toBeGreaterThan(1);
    expect(plain.problems).toEqual([]);
  });

  it('fails loudly when an override names a missing anchor', () => {
    expect(() => convert(novel, meta(), [], { chapters: [{ anchor: 'nope' }] })).toThrow('nope');
  });

  it('hides a book whose source boilerplate cannot be found', () => {
    expect(convert('<body><p>Hello</p></body>', meta(), []).problems).toContain('Source header and footer not found');
  });
});

describe('sanitise', () => {
  it('strips anything that can run or load from elsewhere', () => {
    const out = sanitise(
      '<script>x()</script><p onclick="x()" style="color:red" class="evil cb-center">' +
        '<a href="javascript:x()">a</a><a href="//evil.test">b</a><a href="#b-ok">c</a></p>' +
        '<img src="https://evil.test/t.gif" onerror="x()"><iframe src="x"></iframe><svg onload="x()"></svg>',
      new Map(),
    );
    expect(out).toBe('<p class="cb-center"><a>a</a><a>b</a><a href="#b-ok">c</a></p>');
  });
});

describe('metadata', () => {
  it('formats names', () => {
    expect(displayName('Austen, Jane')).toBe('Jane Austen');
    expect(displayName('Doyle, Arthur Conan, Sir')).toBe('Arthur Conan Doyle');
    expect(displayName('Voltaire')).toBe('Voltaire');
    expect(authorsOf([])).toEqual(['Unknown author']);
  });

  it('maps subjects to an existing genre', () => {
    expect(genreOf(['Courtship -- Fiction', 'Love stories'])).toBe('Romance');
    expect(genreOf(['Whales'])).toBe('Literary Fiction');
  });
});

describe('fetchFile', () => {
  it('refuses paths that leave the book folder', async () => {
    await expect(fetchFile(1, 'images/../../secret')).rejects.toThrow('Refusing');
    await expect(fetchFile(1, 'https://evil.test/x')).rejects.toThrow('Refusing');
  });
});
