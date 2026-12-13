const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync, writeFileSync, mkdtempSync, rmSync } = require('node:fs');
const { execFileSync } = require('node:child_process');
const { tmpdir } = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const readJson = file => JSON.parse(readFileSync(path.join(root, file), 'utf8'));

test('Package, manifest and compatibility versions agree', () => {
  const pkg = readJson('package.json');
  const manifest = readJson('manifest.json');
  assert.equal(manifest.id, pkg.name);
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
  assert.equal(manifest.version, pkg.version);
  assert.equal(readJson('versions.json')[pkg.version], manifest.minAppVersion);
});

test('Version bump preserves metadata and previous compatibility entries', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'human-proof-version-'));
  try {
    const manifest = { ...readJson('manifest.json'), version: '0.0.1' };
    const versions = { '0.0.1': manifest.minAppVersion };
    for (const [file, data] of Object.entries({
      'package.json': { version: '0.0.2' },
      'manifest.json': manifest,
      'versions.json': versions
    })) writeFileSync(path.join(directory, file), JSON.stringify(data));

    execFileSync(process.execPath, [path.join(__dirname, 'version-bump.cjs')], { cwd: directory });
    assert.deepEqual(JSON.parse(readFileSync(path.join(directory, 'manifest.json'), 'utf8')), {
      ...manifest, version: '0.0.2'
    });
    assert.deepEqual(JSON.parse(readFileSync(path.join(directory, 'versions.json'), 'utf8')), {
      ...versions, '0.0.2': manifest.minAppVersion
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('Shell scripts have valid Bash syntax', () => {
  for (const script of ['build.sh', 'git.sh', 'release.sh']) {
    execFileSync('bash', ['-n', path.join(root, script)]);
  }
});

test('An excluded folder blocks its entire branch, including individually tracked descendants', () => {
  const { tracksPath, setPathTracking, excludedByFolder, trackingMarkerPaths } = require('./recording-fixture.cjs');
  const rules = new Map([['Articles', true], ['Articles/Drafts/Final.md', true], ['Articles/Drafts/Private.md', false]]);
  const stopped = setPathTracking(rules, 'Articles/Drafts', false);
  assert.equal(tracksPath(stopped, 'Articles/Published.md'), true);
  assert.equal(tracksPath(stopped, 'Articles/Drafts/Final.md'), false);
  assert.equal(excludedByFolder(stopped, 'Articles/Drafts/Final.md'), true);
  assert.equal(tracksPath(stopped, 'Articles/Drafts/subfolder/New.md'), false);
  assert.equal(tracksPath(stopped, 'Articles/Drafts-old/Note.md'), true);
  assert.equal(excludedByFolder(stopped, 'Articles/Drafts'), false);
  assert.deepEqual(setPathTracking(stopped, 'Articles/Drafts', true), rules);
  assert.equal(tracksPath(setPathTracking(new Map([['Book/Chapter.md', true]]), 'Book', false), 'Book/Chapter.md'), false);
  const explicit = new Map([...stopped, ['Carnet/Note "A".md', true], ['_Brouillons', true]]);
  const filters = { paths: new Set(), prefixes: ['_'] };
  assert.deepEqual(trackingMarkerPaths(explicit, filters), new Set(['Articles', 'Carnet/Note "A".md']));
});

test('Settings exclusions match exact file paths, whole folders and prefixes of each path component', () => {
  const { excludesPath } = require('./recording-fixture.cjs');
  const filters = { paths: new Set(['Articles/Secret.md', 'Book/Drafts']), prefixes: ['_'] };
  assert.equal(excludesPath(filters, 'Articles/Secret.md'), true);
  assert.equal(excludesPath(filters, 'Autres/Secret.md'), false);
  assert.equal(excludesPath(filters, 'Articles/_Brouillon.md'), true);
  assert.equal(excludesPath(filters, '_Archives/Article.md'), true);
  assert.equal(excludesPath(filters, 'Book/_Archives/subfolder/Article.md'), true);
  assert.equal(excludesPath(filters, 'Book/Drafts/subfolder/Chapter.md'), true);
  assert.equal(excludesPath(filters, 'Book/Drafts2/Chapter.md'), false);
  assert.equal(excludesPath(filters, 'Book/Other_Archive/Chapter.md'), false);
});

test('English and French catalogs agree on keys and parameters, with regional language fallback', () => {
  const en = readJson('locales/en.json'), fr = readJson('locales/fr.json');
  const placeholders = value => [...new Set(value.match(/\{\w+\}/g) || [])].sort();
  assert.deepEqual(Object.keys(fr).sort(), Object.keys(en).sort());
  const { t, setLocale, getLocale, resolveLocale } = require('./recording-fixture.cjs');
  const previous = getLocale();
  try {
    assert.equal(resolveLocale('FR_fr'), 'fr');
    assert.equal(resolveLocale('fr-CA'), 'fr');
    assert.equal(resolveLocale('de-DE'), 'en');
    assert.equal(resolveLocale('__proto__'), 'en');
    for (const key of Object.keys(en)) {
      assert.ok(en[key].trim() && fr[key].trim(), key);
      assert.deepEqual(placeholders(en[key]), placeholders(fr[key]), key);
      for (const [locale, catalog] of [['en', en], ['fr', fr]]) {
        setLocale(locale);
        const values = Object.fromEntries(placeholders(catalog[key]).map(value => [value.slice(1, -1), 'VALUE']));
        assert.equal(t(key, values), catalog[key].replace(/\{\w+\}/g, 'VALUE'));
      }
    }
    setLocale('en');
    assert.throws(() => t('analysisTitle'), /Missing translation parameter: path/);
    assert.equal(t('ime'), 'Composition input (IME)');
    setLocale('fr');
    assert.equal(t('ime'), 'Saisie par composition (IME)');
  } finally { setLocale(previous); }
});

test('Changing notes removes only the temporary Human Proof pane, including during an open', async () => {
  const { NotePanel } = require('./recording-fixture.cjs');
  const a = { path: 'A.md' }, b = { path: 'B.md' };
  const editor = { type: 'markdown' };
  const inspector = { type: 'outline' };
  const leaves = new Set([editor, inspector]);
  const revealed = [];
  let waitForLoad;
  const workspace = {
    getLeavesOfType: type => [...leaves].filter(leaf => leaf.type === type),
    getLeaf(mode, direction) {
      assert.deepEqual([mode, direction], ['split', 'vertical']);
      const leaf = {
        getRoot: () => workspace,
        getViewState: () => ({ type: leaf.type, state: leaf.state }),
        async setViewState({ type, state }) {
          leaf.type = type;
          leaf.state = state;
          await waitForLoad;
        },
        detach: () => leaves.delete(leaf)
      };
      leaves.add(leaf);
      return leaf;
    },
    revealLeaf: async leaf => { revealed.push(leaf); }
  };
  const panel = () => new NotePanel(workspace, ['analysis', 'replay'], path => path === b.path ? b : a);
  const first = panel();
  await first.open('analysis', a.path);
  first.noteActivated(null);
  first.noteActivated(a);
  await first.open('replay', a.path, 7);
  assert.equal(revealed[0], revealed[1]);
  assert.equal(leaves.size, 3);

  const reopened = panel();
  reopened.restore();
  reopened.noteActivated(b);
  assert.deepEqual([...leaves], [editor, inspector]);

  let finish;
  waitForLoad = new Promise(resolve => { finish = resolve; });
  const opening = reopened.open('analysis', a.path);
  await Promise.resolve();
  reopened.noteActivated(b);
  finish();
  await opening;
  assert.equal(revealed.length, 2);
  assert.deepEqual([...leaves], [editor, inspector]);
});

test('Paused markers require a retained journal and group notes under the stopped project', async () => {
  const { pausedMarkerPaths, setPathTracking, listRecordedNotes } = require('./recording-fixture.cjs');
  const listings = new Map([
    ['.humanproof', { folders: ['.humanproof/Roman', '.humanproof/.humanproof'], files: ['.humanproof/Notes.jsonl'] }],
    ['.humanproof/Roman', { folders: [], files: ['.humanproof/Roman/A.jsonl', '.humanproof/Roman/B.jsonl'] }]
  ]);
  const notes = await listRecordedNotes({ list: async folder => listings.get(folder) });
  assert.deepEqual([...notes], ['Notes.md', 'Roman/A.md', 'Roman/B.md']);
  const filters = { paths: new Set(), prefixes: [] };
  const stopped = new Map([['Roman', false], ['Notes.md', false], ['Vide', false]]);
  assert.deepEqual([...pausedMarkerPaths(stopped, filters, notes)], ['Notes.md', 'Roman']);
  const resumed = setPathTracking(stopped, 'Roman', true);
  assert.deepEqual([...pausedMarkerPaths(resumed, filters, notes)], ['Notes.md']);
  const pausedChild = setPathTracking(resumed, 'Roman/B.md', false);
  assert.deepEqual([...pausedMarkerPaths(pausedChild, filters, notes)], ['Notes.md', 'Roman/B.md']);
  filters.paths.add('Roman');
  assert.deepEqual([...pausedMarkerPaths(resumed, filters, notes)], ['Notes.md', 'Roman']);
});
