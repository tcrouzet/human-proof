import { OpenTimestampsBrowserClient } from '@otskit/client/browser';
import { bytesToHex, DetachedTimestampFile, hexToBytes, OpSHA256, VerificationError, verifyAgainstRawHeader } from '@otskit/core';
import { t } from './i18n';

export const bitcoinExplorer = 'https://blockstream.info';
const maxBlockChecks = 8;

export interface BitcoinAnchor {
  height: number;
  hash: string;
  time: number;
}

function receiptForDigest(bytes: Uint8Array, digest: string): DetachedTimestampFile {
  if (bytes.length === 0 || bytes.length > 1024 * 1024) throw new Error(t('invalidReceipt'));
  let proof: DetachedTimestampFile;
  try { proof = DetachedTimestampFile.deserialize(bytes); }
  catch { throw new Error(t('invalidReceipt')); }
  if (!(proof.fileHashOp instanceof OpSHA256) || bytesToHex(proof.fileDigest()) !== digest) {
    throw new Error(t('checkpointReceiptMismatch'));
  }
  return proof;
}

export class BitcoinUnavailable extends Error {}

type ReadText = (url: string) => Promise<string>;

export interface PreviousBlockProof {
  receipt: ArrayBuffer;
  digest: string;
  blockHash: string;
}

async function bitcoinHeader(height: number, readText: ReadText) {
  const block = await readText(`${bitcoinExplorer}/api/block-height/${height}`);
  const hash = block.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(hash)) throw new Error(t('checkpointBitcoinUnavailable'));
  const text = await readText(`${bitcoinExplorer}/api/block/${hash}/header`);
  const header = text.trim();
  if (!/^[0-9a-f]{160}$/i.test(header)) throw new Error(t('checkpointBitcoinUnavailable'));
  const bytes = hexToBytes(header);
  const sha = new OpSHA256();
  if (bytesToHex(sha.call(sha.call(bytes)).reverse()) !== hash) throw new Error(t('checkpointBitcoinUnavailable'));
  return { hash, bytes };
}

export async function checkBitcoinReceipt(receipt: ArrayBuffer, digest: string, readText: ReadText, expectedHash?: string, upgrade = true): Promise<(BitcoinAnchor & { receipt: ArrayBuffer }) | null> {
  let bytes: Uint8Array = new Uint8Array(receipt);
  let proof = receiptForDigest(bytes, digest);
  if (!proof.timestamp.hasBitcoinAttestation()) {
    if (!upgrade) return null;
    const upgraded = await new OpenTimestampsBrowserClient().upgrade(bytes).catch(() => undefined);
    if (!upgraded) return null;
    bytes = upgraded;
    proof = receiptForDigest(bytes, digest);
  }

  const roots = new Map<number, Uint8Array[]>();
  for (const { msg, attestation } of proof.timestamp.allAttestations()) {
    if (attestation.kind !== 'bitcoin') continue;
    const entries = roots.get(attestation.height) ?? [];
    entries.push(msg);
    roots.set(attestation.height, entries);
  }
  if (!roots.size) return null;

  const heights = [...roots.keys()].sort((a, b) => a - b);
  let unavailable = heights.length > maxBlockChecks;
  for (const height of heights.slice(0, maxBlockChecks)) {
    const header = await bitcoinHeader(height, readText).catch(() => undefined);
    if (!header) { unavailable = true; continue; }
    if (expectedHash && header.hash !== expectedHash) continue;
    for (const root of roots.get(height) ?? []) {
      try {
        const time = verifyAgainstRawHeader(root, header.bytes);
        return { height, hash: header.hash, time, receipt: Uint8Array.from(bytes).buffer };
      } catch (error) {
        if (!(error instanceof VerificationError)) throw error;
      }
    }
  }
  if (unavailable) throw new BitcoinUnavailable(t('checkpointBitcoinUnavailable'));
  throw new Error(t('checkpointBitcoinInvalid'));
}

export async function verifyPreviousBlock(proof: PreviousBlockProof, readText: ReadText, currentHeight?: number): Promise<void> {
  const block = await checkBitcoinReceipt(proof.receipt, proof.digest, readText, proof.blockHash);
  if (!block || (currentHeight !== undefined && block.height >= currentHeight)) throw new Error(t('checkpointMismatch'));
}
