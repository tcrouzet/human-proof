import { BitcoinUnavailable, checkBitcoinReceipt, type BitcoinAnchor } from './bitcoin-proof';
import { readCheckpoint, sha256, verifyCheckpoint } from './checkpoints';
import { validVaultFolder } from './history';
import { t } from './i18n';
import { reconstructJournal } from './journal';

export interface ExportCheckpoint { manifest: string; receipt: string }
export interface RecordingExport {
  format: 'human-proof-export-v1';
  note: string;
  journal: string;
  journalSHA256: string;
  checkpoints: ExportCheckpoint[];
}

export interface CheckedRecording {
  note: string;
  journal: string;
  events: number;
  verifiedEvents: number;
  journalSHA256: string;
  proofs: { note: string; events: number; createdAt: string; status: 'verified' | 'pending' | 'unavailable'; block?: BitcoinAnchor }[];
}

const encode = (s: string) => new TextEncoder().encode(s).buffer;
export async function makeRecordingExport(note: string, journal: string, checkpoints: ExportCheckpoint[]): Promise<RecordingExport> {
  if (!journal.endsWith('\n')) throw new Error(t('incompleteJournal'));
  return { format: 'human-proof-export-v1', note, journal, journalSHA256: await sha256(encode(journal)), checkpoints };
}

export async function validateRecordingExport(raw: string | RecordingExport, readText: (url: string) => Promise<string>): Promise<CheckedRecording> {
  const value = (typeof raw === 'string' ? JSON.parse(raw) : raw) as Partial<RecordingExport> | null;
  if (!value || value.format !== 'human-proof-export-v1' || !validVaultFolder(value.note) || !/\.md$/i.test(value.note)
    || typeof value.journal !== 'string' || !Array.isArray(value.checkpoints)) throw new Error(t('invalidRecordingExport'));
  const journal = encode(value.journal);
  const journalSHA256 = await sha256(journal);
  if (journalSHA256 !== value.journalSHA256) throw new Error(t('exportDigestMismatch'));
  const { events, incompleteTail } = reconstructJournal(value.journal);
  if (incompleteTail) throw new Error(t('incompleteJournal'));

  let previousDigest: string | null = null;
  let previousLength = 0;
  const entries = [];
  for (const entry of value.checkpoints) {
    if (!entry || typeof entry.manifest !== 'string' || typeof entry.receipt !== 'string'
      || entry.receipt.length > 4 * Math.ceil(1024 * 1024 / 3)) throw new Error(t('invalidRecordingExport'));
    const bytes = encode(entry.manifest);
    const manifest = readCheckpoint(bytes);
    if (manifest.previous !== previousDigest || manifest.journal.bytes <= previousLength) throw new Error(t('checkpointMismatch'));
    await verifyCheckpoint(manifest, journal);
    previousDigest = await sha256(bytes);
    previousLength = manifest.journal.bytes;
    entries.push({ digest: previousDigest, manifest, receipt: entry.receipt });
  }

  const proofs: CheckedRecording['proofs'] = [];
  let verifiedEvents = 0;
  for (const [index, { digest, manifest, receipt }] of entries.entries()) {
    const prefix = { note: manifest.note, events: manifest.journal.events, createdAt: manifest.createdAt };
    const expectedHash = entries[index + 1]?.manifest.previousBlockHash ?? undefined;
    const bytes = Uint8Array.from(atob(receipt), ch => ch.charCodeAt(0)).buffer;
    try {
      // Only consult Bitcoin headers. Calendar URLs embedded in a received file are untrusted.
      const block = await checkBitcoinReceipt(bytes, digest, readText, expectedHash, false);
      const parent = proofs[index - 1];
      if (block && manifest.previousBlockHash && parent?.block && parent.block.height >= block.height) throw new Error(t('checkpointMismatch'));
      if (!block) proofs.push({ ...prefix, status: 'pending' });
      else if (manifest.previousBlockHash && parent?.status !== 'verified') proofs.push({ ...prefix, status: 'unavailable' });
      else {
        const { hash, height, time } = block;
        proofs.push({ ...prefix, status: 'verified', block: { hash, height, time } });
        verifiedEvents = prefix.events;
      }
    } catch (error) {
      if (!(error instanceof BitcoinUnavailable)) throw error;
      proofs.push({ ...prefix, status: 'unavailable' });
    }
  }
  return { note: value.note, journal: value.journal, events, verifiedEvents, journalSHA256, proofs };
}
