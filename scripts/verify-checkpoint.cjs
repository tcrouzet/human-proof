const fs = require('node:fs/promises');
const path = require('node:path');
const { readCheckpoint, sha256, verifyCheckpoint, verifyCheckpointLink, checkBitcoinReceipt, verifyPreviousBlock, validateRecordingExport } = require('./recording-fixture.cjs');

async function readText(url) {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error('Bitcoin block lookup failed.');
  return response.text();
}

async function verify(directory) {
  if (!directory) throw new Error('Usage: node scripts/verify-checkpoint.cjs <recording.humanproof | export-directory>');
  if ((await fs.stat(directory)).isFile()) {
    const report = await validateRecordingExport(await fs.readFile(directory, 'utf8'), readText);
    console.log(report.note);
    for (const [index, proof] of report.proofs.entries()) {
      console.log(index + 1, proof.status, proof.block?.hash ?? '');
    }
    console.log(report.verifiedEvents + '/' + report.events + ' journal entries covered by a verified Bitcoin timestamp.');
    if (report.verifiedEvents < report.events) process.exitCode = 2;
    return;
  }
  const read = async (file) => {
    const bytes = await fs.readFile(path.join(directory, file));
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  };
  const manifestBytes = await read('manifest.json');
  const manifest = readCheckpoint(manifestBytes);
  const journal = await read('journal.jsonl');
  if (journal.byteLength !== manifest.journal.bytes) throw new Error('Exported journal length does not match the manifest.');
  await verifyCheckpoint(manifest, journal);
  const previous = manifest.previous === null ? null : await read('previous-manifest.json');
  await verifyCheckpointLink(manifest, previous, journal);
  if (await sha256(await read('text.md')) !== manifest.textSHA256) throw new Error('Exported note does not match the manifest.');
  if (manifest.format === 'human-proof-checkpoint-v2') {
    const block = await checkBitcoinReceipt(await read('manifest.json.ots'), await sha256(manifestBytes), readText);
    if (!block) throw new Error('Bitcoin confirmation pending.');
    if (manifest.previousBlockHash) {
      await verifyPreviousBlock({ receipt: await read('previous-manifest.json.ots'), digest: manifest.previous,
        blockHash: manifest.previousBlockHash }, readText, block.height);
    }
    console.log('Checkpoint integrity and Bitcoin timestamp verified at block ' + block.height + '.');
  } else console.log('Checkpoint integrity verified. Verify timestamp receipts separately with OpenTimestamps.');
  console.log('Manifest SHA-256: ' + await sha256(manifestBytes));
}

verify(process.argv[2]).catch(error => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
