const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { EditorState } = require('@codemirror/state');
const { fixture, reconstructJournal } = require('./recording-fixture.cjs');

async function benchmark() {
  const paragraph = 'Un paragraphe de travail avec des accents : été.\n';
  const initial = paragraph.repeat(Math.ceil(1000000 / paragraph.length)).slice(0, 1000000);
  const operations = 100000;
  const work = await fixture();
  const timings = enabled => [];
  const samples = { without: timings(), with: timings(), capture: timings() };
  const checksum = text => createHash('sha256').update(text).digest('hex');
  const percentile = values => [...values].sort((a, b) => a - b)[Math.floor(values.length * 0.95)];
  async function run(enabled) {
    let state = EditorState.create({ doc: initial });
    for (let index = 0; index < operations; index++) {
      const from = index % 3 ? state.doc.length : Math.floor(state.doc.length / 2);
      const insert = ['a', 'é', '😀', '\n'][index % 4];
      state = state.update({ selection: { anchor: from } }).state;
      const start = performance.now();
      const transaction = state.update({
        changes: { from, insert },
        userEvent: 'input.type'
      });
      if (enabled) {
        const beforeCapture = performance.now();
        work.recorder.observe('Benchmark.md', transaction, insert);
        samples.capture.push(performance.now() - beforeCapture);
      }
      state = transaction.state;
      samples[enabled ? 'with' : 'without'].push(performance.now() - start);
      if (enabled && (index + 1) % 2000 === 0) {
        await work.recorder.flush();
        assert.equal(work.recorder.error, '');
      }
    }
    return state.doc.toString();
  }
  try {
    const without = await run(false);
    const withRecording = await run(true);
    await work.recorder.flush();
    const [{ text }] = await work.journals();
    const rebuilt = reconstructJournal(text);
    assert.equal(checksum(withRecording), checksum(without));
    assert.equal(checksum(rebuilt.text), checksum(withRecording));
    assert.equal(rebuilt.events, operations + 1);
    const p95 = percentile(samples.capture);
    console.log(JSON.stringify({
      initialCharacters: initial.length, operations,
      transactionP95WithoutMs: percentile(samples.without), transactionP95WithMs: percentile(samples.with),
      captureP95Ms: p95, captureMaximumMs: Math.max(...samples.capture),
      journalBytes: Buffer.byteLength(text), finalCharacters: rebuilt.text.length,
      identicalReconstruction: true, captureBudgetMs: 5
    }, null, 2));
    assert.ok(p95 < 5, `Capture p95 exceeds 5 ms: ${p95}`);
  } finally { await work.close(); }
}

benchmark().catch(error => { console.error(error); process.exitCode = 1; });
