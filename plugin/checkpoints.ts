import { t } from './i18n';
import { reconstructJournal } from './journal';
import { validVaultFolder } from './history';

export interface CheckpointManifest {
  format: 'human-proof-checkpoint-v1' | 'human-proof-checkpoint-v2';
  previousBlockHash?: string | null;
  note: string;
  createdAt: string;
  previous: string | null;
  textSHA256: string;
  journal: { bytes: number; events: number; sha256: string };
}

export async function sha256(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

const encode = (text: string) => new TextEncoder().encode(text).buffer;
const decode = (bytes: ArrayBuffer) => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
const hash = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const positiveInteger = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

export function readCheckpoint(bytes: ArrayBuffer): CheckpointManifest {
  const value = JSON.parse(decode(bytes)) as Partial<CheckpointManifest> | null;
  if (!value || (value.format !== 'human-proof-checkpoint-v1' && value.format !== 'human-proof-checkpoint-v2')
    || (value.format === 'human-proof-checkpoint-v2' && (value.previous === null ? value.previousBlockHash !== null : !hash(value.previousBlockHash)))
    || (value.format === 'human-proof-checkpoint-v1' && value.previousBlockHash !== undefined) || !validVaultFolder(value.note) || !/\.md$/i.test(value.note)
    || typeof value.createdAt !== 'string' || !Number.isFinite(Date.parse(value.createdAt))
    || (value.previous !== null && !hash(value.previous)) || !hash(value.textSHA256)
    || !value.journal || !positiveInteger(value.journal.bytes) || !positiveInteger(value.journal.events) || !hash(value.journal.sha256)) {
    throw new Error(t('invalidCheckpoint'));
  }
  return value as CheckpointManifest;
}

function snapshot(journal: ArrayBuffer, visit?: Parameters<typeof reconstructJournal>[1]) {
  const state = reconstructJournal(decode(journal), visit);
  if (state.incompleteTail) throw new Error(t('incompleteJournal'));
  return state;
}

export async function makeCheckpoint(note: string, journal: ArrayBuffer, previous: ArrayBuffer | null, previousBlockHash: string | null = null): Promise<ArrayBuffer | null> {
  if (!validVaultFolder(note) || !/\.md$/i.test(note)) throw new Error(t('invalidNotePath'));
  const priorManifest = previous ? readCheckpoint(previous) : null;
  if (priorManifest) {
    await verifyCheckpoint(priorManifest, journal);
    if (priorManifest.journal.bytes === journal.byteLength) return null;
  }
  const previousEvents = priorManifest?.journal.events ?? 0;
  let edited = false;
  const state = snapshot(journal, ([kind, , content], before, events) => {
    if (edited || events <= previousEvents || kind === 2 || kind === '@' || kind === 'c') return;
    edited = kind !== '=' || content !== before.toString();
  });
  if (!edited) return null;
  if (previous ? !hash(previousBlockHash) : previousBlockHash !== null) throw new Error(t('checkpointMismatch'));
  const manifest: CheckpointManifest = {
    format: 'human-proof-checkpoint-v2',
    previousBlockHash,
    note,
    createdAt: new Date().toISOString(),
    previous: previous ? await sha256(previous) : null,
    textSHA256: await sha256(encode(state.text)),
    journal: { bytes: journal.byteLength, events: state.events, sha256: await sha256(journal) }
  };
  return encode(JSON.stringify(manifest, null, 2) + '\n');
}

export async function verifyCheckpoint(manifest: CheckpointManifest, history: ArrayBuffer): Promise<{ text: ArrayBuffer; journal: ArrayBuffer }> {
  if (manifest.journal.bytes > history.byteLength) throw new Error(t('checkpointMismatch'));
  const journal = history.slice(0, manifest.journal.bytes);
  if (await sha256(journal) !== manifest.journal.sha256) throw new Error(t('checkpointMismatch'));
  const state = snapshot(journal);
  if (state.events < 2) throw new Error(t('checkpointNeedsHistory'));
  const text = encode(state.text);
  if (state.events !== manifest.journal.events || await sha256(text) !== manifest.textSHA256) throw new Error(t('checkpointMismatch'));
  return { text, journal };
}

export async function verifyCheckpointLink(manifest: CheckpointManifest, previous: ArrayBuffer | null, history: ArrayBuffer): Promise<void> {
  if (!previous) {
    if (manifest.previous !== null) throw new Error(t('checkpointMismatch'));
    return;
  }
  const prior = readCheckpoint(previous);
  if (prior.journal.bytes >= manifest.journal.bytes || await sha256(previous) !== manifest.previous) throw new Error(t('checkpointMismatch'));
  await verifyCheckpoint(prior, history);
}
