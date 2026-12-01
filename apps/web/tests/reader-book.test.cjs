const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const { JSDOM } = require('jsdom');
// Compile in memory, as pdf-export.test.cjs does, but following relative imports.
require.extensions['.ts'] = (module, filename) => module._compile(
  ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true, resolveJsonModule: true },
  }).outputText, filename);
const { buildReaderBook, sanitise, percentAt } = require(path.join(__dirname, '../src/lib/reader-book.ts'));
const { findByAnchor } = require(path.join(__dirname, '../src/lib/published-book.ts'));
const purify = require('dompurify')(new JSDOM('').window);

const data = (over = {}) => ({
  hasAccess: true,
  price: 10,
  book: {
    id: 'b', title: 'A <b> title', user: { name: 'Ann' },
    chapters: [{ id: 'c1', number: 1, title: 'One', content: '<p id="x">Hi</p>' }, { id: 'c2', number: 2, title: 'Two', content: null }],
  },
  frontMatter: [{ id: 'f', kind: 'FRONT_MATTER', title: 'Preface', content: '<h2>Preface</h2>' }],
  backMatter: [{ id: 'k', kind: 'BACK_MATTER', title: 'Notes', content: '<p>n</p>' }],
  ...over,
});

test('sections run cover, contents, front, chapters, back, end', () => {
  const book = buildReaderBook(data(), purify);
  assert.deepEqual(book.sections.map((s) => s.key), ['cover', 'front', 'f', 'c1', 'c2', 'k', 'end']);
  assert.deepEqual(book.sections.filter((s) => s.isChapter).map((s) => s.key), ['c1', 'c2']);
  assert.match(book.sections[4].html(), /not been written/);
});

test('preview keeps chapter 1 only and lists the rest as locked', () => {
  const d = data({ hasAccess: false });
  d.frontMatter[0].content = null;
  d.backMatter[0].content = null;
  const book = buildReaderBook(d, purify);
  assert.deepEqual(book.sections.map((s) => s.key), ['cover', 'front', 'c1', 'end']);
  assert.deepEqual(book.toc.map((t) => t.section), [null, 2, null, null]);
});

test('a heading is added only when the text lacks one, and titles are escaped', () => {
  const [, front, preface, one] = buildReaderBook(data(), purify).sections;
  assert.match(front.html(), /A &lt;b&gt; title/);
  assert.doesNotMatch(preface.html(), /rd-heading/);
  assert.match(one.html(), /rd-heading/);
});

test('imported titles keep their own numbering', () => {
  const d = data();
  d.book.source = { authors: ['Ann'] };
  assert.equal(buildReaderBook(d, purify).sections[3].label, 'One');
});

test('sanitising removes active content and keeps layout hooks', () => {
  const out = sanitise(
    '<p id="b-1" class="cb-center" lang="fr" dir="rtl" style="position:fixed" onclick="x()">t</p><script>x</script>' +
    '<img src="https://e.x/a.png" loading="lazy" onerror="x()"><a href="javascript:x()">l</a><iframe src="//e"></iframe>' +
    '<svg><a/></svg><style>p{}</style><form><input></form>', purify);
  assert.doesNotMatch(out, /script|onerror|onclick|javascript|iframe|svg|style|form|input|loading/);
  for (const keep of ['id="b-1"', 'class="cb-center"', 'lang="fr"', 'dir="rtl"', 'a.png']) assert.ok(out.includes(keep), keep);
});

test('plain-text imports become paragraphs', () => {
  assert.equal(sanitise('one\ntwo <crew>', purify), '<p>one</p><p>two &lt;crew&gt;</p>');
});

test('anchors and overall progress', () => {
  const { sections } = buildReaderBook(data(), purify);
  assert.equal(findByAnchor(sections, 'x').key, 'c1');
  assert.equal(findByAnchor(sections, ''), undefined);
  assert.equal(percentAt(sections, 0, 0), 0);
  assert.equal(percentAt(sections, 5, 1), 100);
});
