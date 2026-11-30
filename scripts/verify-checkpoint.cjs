const fs = require('node:fs/promises');
const path = require('node:path');
const { readCheckpoint, sha256, verifyCheckpoint, verifyCheckpointLink } = require('./recording-fixture.cjs');

async function verify(directory) {
  if (!directory) throw new Error('Usage: node scripts/verify-checkpoint.cjs <export-directory>');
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
  console.log('Checkpoint integrity verified. Verify timestamp receipts separately with OpenTimestamps.');
  console.log('Manifest SHA-256: ' + await sha256(manifestBytes));
}

verify(process.argv[2]).catch(error => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
