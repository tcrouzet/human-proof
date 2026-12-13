import { arrayBufferToBase64, type DataAdapter } from 'obsidian';
import type { BitcoinAnchor, PreviousBlockProof } from './bitcoin-proof';
import { readCheckpoint, sha256, type CheckpointManifest } from './checkpoints';
import { checkpointRoot, journalPath, validVaultFolder } from './history';
import { makeRecordingExport } from './recording-export';
import { getLocale, t } from './i18n';
import source from './checkpoint-worker.ts?worker';
import type { ManifestRequest, ManifestResult } from './checkpoint-worker';

export interface CheckpointEntry {
  note: string;
  id: string;
  latest: boolean;
  manifest: CheckpointManifest | null;
  previousSubmission?: CheckpointManifest | null;
  bitcoin: BitcoinAnchor | null;
}

function manifestsIn(files: string[]) {
  const present = new Set(files);
  const manifests: { id: string; path: string; hasReceipt: boolean; hasBitcoinDetails: boolean }[] = [];
  for (const path of files) {
    const id = /(?:^|\/)(\d{8})\.json$/.exec(path)?.[1];
    if (!id) continue;
    const hasBitcoinProof = present.has(path + '.bitcoin.ots');
    manifests.push({ id, path, hasReceipt: hasBitcoinProof || present.has(path + '.ots'),
      hasBitcoinDetails: hasBitcoinProof && present.has(path + '.bitcoin.json') });
  }
  return manifests.sort((a, b) => a.id.localeCompare(b.id));
}

export class CheckpointStore {
  constructor(private readonly adapter: DataAdapter, private readonly configDir: string) {}

  private directory(note: string): string {
    if (!validVaultFolder(note, this.configDir) || !/\.md$/i.test(note)) throw new Error(t('invalidNotePath'));
    return `${checkpointRoot}/${note}`;
  }

  private manifestPath(note: string, id: string): string {
    if (!/^\d{8}$/.test(id)) throw new Error(t('invalidCheckpoint'));
    return `${this.directory(note)}/${id}.json`;
  }

  private async mkdir(path: string): Promise<void> {
    let current = '';
    for (const part of path.split('/')) {
      current = current ? `${current}/${part}` : part;
      if (!(await this.adapter.exists(current))) await this.adapter.mkdir(current);
    }
  }

  private async history(note: string): Promise<ArrayBuffer | null> {
    const path = journalPath(note, this.configDir);
    return (await this.adapter.exists(path)) ? this.adapter.readBinary(path) : null;
  }

  async hasLaterEntries(note: string, submittedBytes: number): Promise<boolean> {
    const stat = await this.adapter.stat(journalPath(note, this.configDir));
    return stat?.type === 'file' && stat.size > submittedBytes;
  }

  private async manifests(note: string) {
    const directory = this.directory(note);
    if (!(await this.adapter.exists(directory))) return [];
    const { files } = await this.adapter.list(directory);
    return manifestsIn(files);
  }

  private async readBitcoinAnchor(path: string): Promise<BitcoinAnchor | null> {
    try {
      const data = JSON.parse(await this.adapter.read(path + '.bitcoin.json')) as Partial<BitcoinAnchor> | null;
      if (data && typeof data.height === 'number' && Number.isSafeInteger(data.height) && data.height >= 0
        && typeof data.time === 'number' && Number.isInteger(data.time) && data.time > 0 && data.time <= 0xffffffff
        && typeof data.hash === 'string' && /^[0-9a-f]{64}$/.test(data.hash)) {
        return { height: data.height, hash: data.hash, time: data.time };
      }
    } catch { return null; }
    return null;
  }

  async list(note?: string): Promise<CheckpointEntry[]> {
    const root = note ? this.directory(note) : checkpointRoot;
    if (!(await this.adapter.exists(root))) return [];
    const directories = [root];
    const entries: CheckpointEntry[] = [];
    for (const directory of directories) {
      const { files, folders } = await this.adapter.list(directory);
      if (!note) for (const folder of folders) directories.push(folder);
      const path = directory.slice(checkpointRoot.length + 1);
      if (!/\.md$/i.test(path) || !validVaultFolder(path, this.configDir)) continue;
      let previousSubmission: CheckpointManifest | null | undefined;
      const submitted = manifestsIn(files).filter(file => file.hasReceipt);
      for (const file of submitted) {
        const manifest = await this.adapter.readBinary(file.path).then(readCheckpoint).catch(() => null);
        const bitcoin = file.hasBitcoinDetails ? await this.readBitcoinAnchor(file.path) : null;
        entries.push({ note: path, id: file.id, latest: file === submitted[submitted.length - 1], manifest, previousSubmission, bitcoin });
        previousSubmission = manifest;
      }
    }
    return entries.sort((a, b) => (b.manifest?.createdAt ?? '').localeCompare(a.manifest?.createdAt ?? '')
      || a.note.localeCompare(b.note) || b.id.localeCompare(a.id));
  }

  async read(note: string, id: string) {
    const path = this.manifestPath(note, id);
    const bytes = await this.adapter.readBinary(path);
    const hasBitcoinProof = await this.adapter.exists(path + '.bitcoin.ots');
    return { id, manifest: readCheckpoint(bytes), bytes, hasBitcoinProof,
      hasReceipt: hasBitcoinProof || await this.adapter.exists(path + '.ots') };
  }

  async readReceipt(note: string, id: string): Promise<ArrayBuffer> {
    const path = this.manifestPath(note, id);
    const verified = path + '.bitcoin.ots';
    return this.adapter.readBinary(await this.adapter.exists(verified) ? verified : path + '.ots');
  }

  private async runManifestWorker(request: ManifestRequest): Promise<ArrayBuffer | null> {
    const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
    let worker: Worker | undefined;
    try {
      const task = worker = new Worker(url);
      return await new Promise<ArrayBuffer | null>((resolve, reject) => {
        task.onmessage = ({ data }: MessageEvent<ManifestResult>) => {
          if ('error' in data) reject(new Error(data.error));
          else resolve(data.bytes);
        };
        task.onerror = event => { event.preventDefault(); reject(new Error(t('checkpointPreparationFailed'))); };
        task.onmessageerror = () => reject(new Error(t('checkpointPreparationFailed')));
        task.postMessage(request, [request.journal]);
      });
    } finally {
      worker?.terminate();
      URL.revokeObjectURL(url);
    }
  }

  async exportRecording(note: string) {
    const journal = await this.history(note);
    if (!journal) throw new Error(t('noHistory'));
    const decode = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
    const checkpoints = [];
    for (const file of await this.manifests(note)) {
      if (!file.hasReceipt) continue;
      const manifest = decode.decode(await this.adapter.readBinary(file.path));
      const receipt = arrayBufferToBase64(await this.readReceipt(note, file.id));
      checkpoints.push({ manifest, receipt });
    }
    return makeRecordingExport(note, decode.decode(journal), checkpoints);
  }

  async prepare(note: string) {
    const files = await this.manifests(note);
    const lastId = files[files.length - 1]?.id;
    const submitted = files.reverse().find(file => file.hasReceipt);
    const previous = submitted ? await this.read(note, submitted.id) : null;
    const anchor = submitted?.hasBitcoinDetails ? await this.readBitcoinAnchor(submitted.path) : null;
    if (submitted && !anchor) return 'waiting' as const;
    const journal = await this.history(note);
    if (!journal) {
      if (previous) throw new Error(t('noHistory'));
      return null;
    }
    const bytes = await this.runManifestWorker({ kind: 'prepare', note, journal, previousBlockHash: anchor?.hash ?? null, previous: previous?.bytes ?? null, locale: getLocale() });
    if (!bytes) return null;
    const id = String(lastId ? Number(lastId) + 1 : 1).padStart(8, '0');
    const previousProof = previous && anchor ? {
      digest: await sha256(previous.bytes), receipt: await this.readReceipt(note, previous.id), blockHash: anchor.hash
    } : null;
    return { id, bytes, previousProof };
  }

  async verify(note: string, id: string): Promise<PreviousBlockProof | null> {
    const stored = await this.read(note, id);
    const journal = await this.history(note);
    if (!journal) throw new Error(t('noHistory'));
    const earlier = (await this.manifests(note)).reverse().filter(file => file.id < id);
    let previous: ArrayBuffer | null = null;
    let previousProof: PreviousBlockProof | null = null;
    if (stored.manifest.previous) {
      for (const file of earlier) {
        if (!file.hasReceipt && stored.manifest.format === 'human-proof-checkpoint-v2') continue;
        const bytes = await this.adapter.readBinary(file.path);
        if (await sha256(bytes) === stored.manifest.previous) {
          previous = bytes;
          if (stored.manifest.previousBlockHash) {
            previousProof = { digest: stored.manifest.previous, receipt: await this.readReceipt(note, file.id), blockHash: stored.manifest.previousBlockHash };
          }
          break;
        }
        if (file.hasReceipt) break;
      }
    } else if (earlier.some(file => file.hasReceipt)) {
      throw new Error(t('checkpointMismatch'));
    }
    await this.runManifestWorker({ kind: 'verify', manifest: stored.manifest, journal, previous, locale: getLocale() });
    return previousProof;
  }

  private async writeNewFile(path: string, bytes: ArrayBuffer): Promise<void> {
    await this.adapter.writeBinary(path + '.pending', bytes);
    await this.adapter.rename(path + '.pending', path);
  }

  async saveSubmission(note: string, id: string, manifest: ArrayBuffer, digest: string, receipt: ArrayBuffer): Promise<void> {
    if (receipt.byteLength === 0 || receipt.byteLength > 1024 * 1024) throw new Error(t('invalidReceipt'));
    const path = this.manifestPath(note, id);
    if (await this.adapter.exists(path)) {
      const { bytes, hasReceipt } = await this.read(note, id);
      if (await sha256(bytes) !== digest) throw new Error(t('checkpointExists'));
      if (hasReceipt) return;
    } else {
      await this.mkdir(this.directory(note));
      await this.writeNewFile(path, manifest);
    }
    await this.writeNewFile(path + '.ots', receipt);
  }

  async saveBitcoinReceipt(note: string, id: string, digest: string, block: BitcoinAnchor & { receipt: ArrayBuffer }): Promise<void> {
    const { bytes, hasBitcoinProof } = await this.read(note, id);
    if (await sha256(bytes) !== digest) throw new Error(t('checkpointMismatch'));
    const { receipt, height, hash, time } = block;
    if (receipt.byteLength === 0 || receipt.byteLength > 1024 * 1024) throw new Error(t('invalidReceipt'));
    const path = this.manifestPath(note, id);
    if (!hasBitcoinProof) await this.writeNewFile(path + '.bitcoin.ots', receipt);
    await this.adapter.write(path + '.bitcoin.json', JSON.stringify({ height, hash, time }));
  }
}
