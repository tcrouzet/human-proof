const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { buildSync } = require('esbuild');

const root = path.resolve(__dirname, '..');
const bundle = buildSync({
  stdin: { contents: "export * from './plugin/capture'; export * from './plugin/note-panel'; export * from './plugin/history'; export * from './plugin/journal'; export * from './plugin/analysis'; export * from './plugin/statistics'; export * from './plugin/timeline'; export * from './plugin/tracking'; export * from './plugin/checkpoints'; export * from './plugin/recording-export'; export * from './plugin/bitcoin-proof'; export * from './plugin/i18n'; export * from './plugin/replay/journal'; export * from './plugin/replay/doomed-history'; export * from './plugin/replay/tool-history'; export * from './plugin/replay/controller'; export * from './plugin/replay/doomed'; export * from './plugin/replay/doomed-presentation';", resolveDir: root, loader: 'ts' },
  bundle: true, write: false, format: 'cjs', platform: 'node', external: ['@codemirror/state']
}).outputFiles[0].text;
const loaded = { exports: {} };
new Function('require', 'module', 'exports', bundle)(require, loaded, loaded.exports);
const { HistoryStore, Recorder } = loaded.exports;

async function fixture() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'human-proof-recording-'));
  const configDir = 'Configuration';
  const io = {
    exists: async file => {
      try { await fs.stat(path.join(directory, file)); return true; }
      catch (error) { if (error.code === 'ENOENT') return false; throw error; }
    },
    mkdir: file => fs.mkdir(path.join(directory, file)),
    read: file => fs.readFile(path.join(directory, file), 'utf8'),
    write: (file, text) => fs.writeFile(path.join(directory, file), text),
    append: (file, text) => fs.appendFile(path.join(directory, file), text),
    rename: (from, to) => fs.rename(path.join(directory, from), path.join(directory, to))
  };
  const store = new HistoryStore(io, configDir);
  await store.open();
  const recorder = new Recorder(store, () => {}, undefined, globalThis);
  const journals = async () => {
    const files = await fs.readdir(path.join(directory, store.root), { recursive: true });
    return Promise.all(files.filter(file => file.endsWith('.jsonl')).sort().map(async file => ({
      path: path.join(directory, store.root, file),
      text: await fs.readFile(path.join(directory, store.root, file), 'utf8')
    })));
  };
  return {
    directory, configDir, io, store, recorder, journals,
    close: async () => {
      await recorder.close().catch(() => {});
      await fs.rm(directory, { recursive: true, force: true });
    }
  };
}

module.exports = { ...loaded.exports, fixture, root };
