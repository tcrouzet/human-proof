const assert = require('node:assert/strict');
const { test } = require('node:test');
const { EditorState, EditorSelection } = require('@codemirror/state');
const { fixture, HistoryStore, Recorder, reconstructJournal, validVaultFolder, encodeRows, replayRecording, ToolHistory, DoomedHistory, ReplayController, compareDoomed, DoomedPresentation, DOOMED_LIMITS, analyzeWriting, interpretWriting, Distribution, timelineRates, setLocale, t, makeCheckpoint, readCheckpoint } = require('./recording-fixture.cjs');
setLocale('fr');

async function setup(t) {
  const result = await fixture();
  t.after(() => result.close());
  return result;
}

test('Checkpoints require edits after the previous submission', async t => {
  const { recorder, store } = await setup(t);
  const note = 'Roman/Chapitre.md';
  const base = EditorState.create({ doc: 'Chapitre' });
  const journal = async () => new TextEncoder().encode(await store.read(note)).buffer;
  recorder.bind(note, base.doc);
  recorder.copy(note, base.doc, EditorSelection.single(0, 1));
  await recorder.flush();
  assert.equal(await makeCheckpoint(note, await journal(), null), null);

  const edit = base.update({ changes: { from: 8, insert: '.' }, userEvent: 'input.type' });
  recorder.observe(note, edit);
  await recorder.flush();
  const first = await makeCheckpoint(note, await journal(), null);
  assert.ok(first);
  assert.equal(await makeCheckpoint(note, await journal(), first), null);

  recorder.release(note);
  recorder.bind(note, edit.newDoc);
  recorder.copy(note, edit.newDoc, EditorSelection.single(0, 1));
  await recorder.flush();
  assert.equal(await makeCheckpoint(note, await journal(), first), null);

  const insert = edit.state.update({ changes: { from: 9, insert: ' Ensuite' }, userEvent: 'input.type' });
  const undo = insert.state.update({ changes: { from: 9, to: insert.newDoc.length }, userEvent: 'undo' });
  recorder.observe(note, insert);
  recorder.observe(note, undo);
  await recorder.flush();
  const bytes = await journal();
  await assert.rejects(makeCheckpoint(note, bytes, first), /jalon/i);
  const blockHash = '1234'.repeat(16);
  const next = await makeCheckpoint(note, bytes, first, blockHash);
  assert.ok(next);
  assert.equal(readCheckpoint(first).previousBlockHash, null);
  const linked = readCheckpoint(next);
  assert.equal(linked.format, 'human-proof-checkpoint-v2');
  assert.equal(linked.previousBlockHash, blockHash);
  const encode = value => new TextEncoder().encode(JSON.stringify(value)).buffer;
  assert.throws(() => readCheckpoint(encode({ ...linked, previousBlockHash: null })));
  const legacy = { ...readCheckpoint(first), format: 'human-proof-checkpoint-v1' };
  delete legacy.previousBlockHash;
  assert.equal(readCheckpoint(encode(legacy)).format, 'human-proof-checkpoint-v1');
  const transition = await makeCheckpoint(note, bytes, encode(legacy), blockHash);
  assert.equal(readCheckpoint(transition).previousBlockHash, blockHash);
  assert.equal(readCheckpoint(next).textSHA256, readCheckpoint(first).textSHA256);
});

test('Transactions preserve typing, composition, cut, paste, undo, redo and atomic ranges', async t => {
  const { recorder, journals } = await setup(t);
  let state = EditorState.create({ doc: 'Un été 😀\nDeux lignes', extensions: EditorState.allowMultipleSelections.of(true) });
  const expected = [state.doc.toString()];
  for (const spec of [
    { changes: { from: 2, insert: ' bel' }, userEvent: 'input.type' },
    { changes: { from: 0, to: 2, insert: 'é\u0301' }, userEvent: 'input.type.compose' },
    { changes: [{ from: 0, to: 1 }, { from: 10, to: 12 }], userEvent: 'delete.cut' },
    { changes: { from: 0, insert: 'Collage\n中文\n' }, userEvent: 'input.paste' },
    { changes: { from: 0, to: 3 }, userEvent: 'undo' },
    { changes: { from: 0, insert: 'Col' }, userEvent: 'redo' },
    { changes: { from: 0, insert: 'Autre plugin : ' }, userEvent: 'custom.programmatic' }
  ]) {
    const transaction = state.update(spec);
    recorder.observe('Roman/Chapitre.md', transaction);
    state = transaction.state;
    expected.push(state.doc.toString());
  }
  assert.equal((await journals()).length, 0, 'No disk journal is written during capture');
  await recorder.flush();
  const [{ text }] = await journals();
  const lines = text.trimEnd().split('\n');
  assert.equal(lines.length, expected.length);
  for (let index = 0; index < lines.length; index++) {
    assert.equal(reconstructJournal(lines.slice(0, index + 1).join('\n') + '\n').text, expected[index]);
  }
  const decoded = replayRecording(text);
  const player = new ReplayController(decoded.recording, { set: setTimeout, clear: clearTimeout }, decoded.delays);
  t.after(() => player.dispose());
  for (let index = expected.length - 1; index >= 0; index--) {
    player.select(index);
    assert.equal(player.state.text, expected[index]);
    assert.equal(player.state.error, null);
  }
  player.select(expected.length - 1);
  for (let index = expected.length - 2; index >= 0; index--) {
    player.previous();
    assert.equal(player.state.text, expected[index]);
    assert.equal(player.state.error, null);
  }
  const records = lines.map(JSON.parse);
  assert.deepEqual(records.slice(1).map(record => record[0]), ['e', 'i', 'x', 'p', 'u', 'r', 'e']);
  assert.equal(records[1][3], 'input.type');
  assert.equal(records[3][2].length, 2);
  assert.equal(records[0][0], 2);
  assert.equal(records[7][3], 'custom.programmatic');
  assert.ok(records.every(record => Number.isSafeInteger(record[1]) && record[1] >= 0));
  assert.ok(Number.isFinite(recorder.p95Ms));
});

test('Copy records selection without changing the document or reading the clipboard', async t => {
  const { recorder, journals } = await setup(t);
  const state = EditorState.create({ doc: 'À copier 😀', selection: EditorSelection.range(2, 8) });
  recorder.copy('Copie.md', state.doc, state.selection);
  await recorder.flush();
  const [{ text }] = await journals();
  const event = JSON.parse(text.trimEnd().split('\n')[1]);
  assert.equal(event[0], 'c');
  assert.deepEqual(event[2], [[2, 8]]);
  assert.equal(reconstructJournal(text).text, state.doc.toString());
  assert.equal(event.length, 3);
});

test('Copy synchronizes an unobserved document change before recording its selection', async t => {
  const { recorder, journals } = await setup(t);
  recorder.bind('Copie.md', EditorState.create({ doc: 'a' }).doc);
  const current = EditorState.create({ doc: 'À copier 😀', selection: EditorSelection.range(2, 8) });
  recorder.copy('Copie.md', current.doc, current.selection);
  await recorder.flush();
  const [{ text }] = await journals();
  const rows = text.trimEnd().split('\n').map(JSON.parse);
  assert.deepEqual(rows.map(row => row[0]), [2, '=', 'c']);
  assert.equal(rows[1][2], current.doc.toString());
  assert.deepEqual(rows[2][2], [[2, 8]]);
  assert.equal(reconstructJournal(text).text, current.doc.toString());
});

test('Mirror updates from a second pane are not recorded twice; divergence is an explicit gap', async t => {
  const { recorder, journals } = await setup(t);
  const initial = EditorState.create({ doc: 'Bonjour' });
  const first = initial.update({ changes: { from: 7, insert: ' !' }, userEvent: 'input.type' });
  recorder.observe('Note.md', first);
  recorder.observe('Note.md', initial.update({ changes: { from: 7, insert: ' !' } }));
  const externalText = 'Version extérieure';
  const external = EditorState.create({ doc: externalText, selection: { anchor: externalText.length } });
  const next = external.update({ changes: { from: external.doc.length, insert: '.' }, userEvent: 'input.type' });
  recorder.observe('Note.md', next, '.');
  await recorder.flush();
  const [{ text }] = await journals();
  assert.deepEqual(text.trimEnd().split('\n').map(JSON.parse).map(event => event[0]), [2, 'e', '=', '+']);
  assert.equal(reconstructJournal(text).text, next.newDoc.toString());
  assert.equal(recorder.transactions, 2);
});

test('Overlapping flush requests and edits during disk writes preserve sequence without duplicates', async t => {
  const { recorder, journals } = await setup(t);
  let state = EditorState.create();
  const first = state.update({ changes: { from: 0, insert: 'A' } });
  recorder.observe('Note.md', first);
  const a = recorder.flush(), b = recorder.flush();
  state = first.state;
  const second = state.update({ changes: { from: 1, insert: 'B' } });
  recorder.observe('Note.md', second);
  await Promise.all([a, b, recorder.flush()]);
  const [{ text }] = await journals();
  assert.equal(reconstructJournal(text).text, 'AB');
  assert.deepEqual(text.trimEnd().split('\n').map(JSON.parse).map(event => event[0]), [2, 'e', 'e']);
  assert.equal(recorder.pending, 0);
});

test('Idle capture is flushed automatically', async t => {
  const { store, journals } = await setup(t);
  let resolve;
  const saved = new Promise(done => { resolve = done; });
  const recorder = new Recorder(store, resolve, undefined, globalThis);
  t.after(() => recorder.close());
  recorder.observe('Note.md', EditorState.create().update({ changes: { from: 0, insert: 'Automatique' } }));
  await saved;
  assert.equal(reconstructJournal((await journals())[0].text).text, 'Automatique');
});

test('Renaming a folder moves the mirrored journal and keeps edits across restart', async t => {
  const { recorder, configDir, store, io, journals } = await setup(t);
  const first = EditorState.create().update({ changes: { from: 0, insert: 'A' } });
  recorder.observe('Roman/Note.md', first);
  recorder.rename('Roman', 'Livre', true);
  const second = first.state.update({ changes: { from: 1, insert: 'B' } });
  recorder.observe('Livre/Note.md', second);
  await recorder.flush();
  assert.equal(await store.read('Roman/Note.md'), null);
  const reopened = new HistoryStore(io, configDir);
  await reopened.open();
  assert.equal(reconstructJournal(await reopened.read('Livre/Note.md')).text, 'AB');
  assert.equal((await journals()).length, 1);
  assert.equal(reconstructJournal((await journals())[0].text).text, 'AB');
});

test('Reopening a note reuses its journal, records gaps and avoids repeating an unchanged baseline', async t => {
  const { recorder, journals } = await setup(t);
  const state = EditorState.create({ doc: 'Premier état' });
  recorder.bind('Note.md', state.doc);
  await recorder.flush();
  recorder.release('Note.md');
  recorder.bind('Note.md', state.doc);
  await recorder.flush();
  recorder.release('Note.md');
  recorder.bind('Note.md', EditorState.create({ doc: 'État rouvert' }).doc);
  await recorder.flush();
  const all = await journals();
  assert.equal(all.length, 1);
  const rows = all[0].text.trimEnd().split('\n').map(JSON.parse);
  assert.deepEqual(rows.map(row => row[0]), [2, '@', '=']);
  assert.equal(rows[0][2], 'Premier état');
  assert.deepEqual(rows[1].slice(2), [1]);
  assert.equal(rows[2][2], 'État rouvert');
  assert.equal(reconstructJournal(all[0].text).text, 'État rouvert');
});

test('Deleting and recreating a note keeps its path history and marks the new imported text', async t => {
  const { recorder, journals } = await setup(t);
  recorder.bind('Note.md', EditorState.create({ doc: 'Archive' }).doc);
  await recorder.flush();
  await recorder.forget('Note.md');
  recorder.bind('Note.md', EditorState.create({ doc: 'Nouvelle note' }).doc);
  await recorder.flush();
  const all = await journals();
  assert.equal(all.length, 1);
  assert.deepEqual(all[0].text.trimEnd().split('\n').map(JSON.parse).map(row => [row[0], row[2]]), [[2, 'Archive'], ['=', 'Nouvelle note']]);
  assert.equal(reconstructJournal(all[0].text).text, 'Nouvelle note');
});

test('A failed partial append stops capture, preserves the file and never retries blindly', async t => {
  const { recorder, io, journals } = await setup(t);
  const append = io.append;
  io.append = async (file, text) => {
    await append(file, text.slice(0, text.indexOf('\n') + 8));
    throw new Error('Disque indisponible');
  };
  const first = EditorState.create({ doc: 'Base' }).update({ changes: { from: 4, insert: 'A' } });
  recorder.observe('Note.md', first);
  await assert.rejects(recorder.flush(), /Disque indisponible/);
  const [{ text }] = await journals();
  assert.equal(recorder.error, 'Disque indisponible');
  assert.deepEqual(reconstructJournal(text), { text: 'Base', events: 1, incompleteTail: true });
  recorder.observe('Note.md', first.state.update({ changes: { from: 5, insert: 'B' } }));
  await assert.rejects(recorder.flush(), /Disque indisponible/);
  assert.equal((await journals())[0].text, text);
});

test('A full buffer stops recording without throwing into the editor', async t => {
  const { recorder } = await setup(t);
  const transaction = EditorState.create().update({ changes: { from: 0, insert: 'x'.repeat(9 * 1024 * 1024) }, userEvent: 'input.paste' });
  assert.doesNotThrow(() => recorder.observe('Note.md', transaction));
  assert.match(recorder.error, /saturé/);
  assert.ok(recorder.pending < 16 * 1024 * 1024);
  assert.equal(transaction.state.doc.length, 9 * 1024 * 1024);
});

test('Unsafe paths and unsupported journals are rejected without replacing data', async t => {
  const { io, configDir, store, recorder } = await setup(t);
  for (const folder of ['', '/', '../ailleurs', 'a/../b', '/tmp', configDir, `${configDir}/plugins`, 'a\\b', 'a//b', '.git/objects', 'a\x00b', 'a\x1fb', 'a\x7fb']) {
    assert.equal(validVaultFolder(folder, configDir), false, folder);
    await assert.rejects(store.read(folder), /invalide/);
    await assert.rejects(store.append(folder, ''), /invalide/);
  }
  assert.equal(validVaultFolder('Historiques é/Écriture'), true);
  assert.equal(validVaultFolder('Configuration notes', configDir), true);
  const file = store.root + '/Note.jsonl';
  await io.write(file, '[99,0,""]\n');
  recorder.bind('Note.md', EditorState.create({ doc: 'Texte' }).doc);
  await assert.rejects(recorder.flush(), /invalide/);
  assert.equal(await io.read(file), '[99,0,""]\n');
});

test('Reconstruction rejects unknown operations, deleted text and offsets', async t => {
  const { recorder, journals } = await setup(t);
  recorder.observe('Note.md', EditorState.create({ doc: 'abc' }).update({ changes: { from: 1, to: 2, insert: 'Z' } }));
  await recorder.flush();
  const [{ text }] = await journals();
  assert.equal(reconstructJournal(text).text, 'aZc');
  for (const corrupt of [
    records => { records[1][0] = 'unknown'; },
    records => { records[1][2][0][1] = 'incorrect'; },
    records => { records[1][2][0][0] = -1; }
  ]) {
    const records = text.trimEnd().split('\n').map(JSON.parse);
    corrupt(records);
    assert.throws(() => reconstructJournal(records.map(JSON.stringify).join('\n') + '\n'), /invalide/);
  }
  assert.deepEqual(reconstructJournal(text + '{"interrupted":'), { text: 'aZc', events: 2, incompleteTail: true });
});

test('Typing runs keep Unicode positions, transaction count and individual intervals without mutating input', () => {
  const rows = [[2, 0, ''], ['+', 10, 0, 'a'], ['+', 20, 1, '😀'], ['+', 30, 3, '\n'], ['+', 40, 0, 'é']];
  const before = JSON.stringify(rows);
  const encoded = encodeRows(rows);
  assert.deepEqual(encoded.trimEnd().split('\n').map(JSON.parse), [[2, 0, ''], ['+', 10, 0, 'a😀\n', [20, 30]], ['+', 40, 0, 'é']]);
  assert.equal(JSON.stringify(rows), before);
  assert.deepEqual(replayRecording(encoded).delays, [10, 20, 30, 40]);
  assert.deepEqual(reconstructJournal(encoded), { text: 'éa😀\n', events: 5, incompleteTail: false });
  assert.throws(() => reconstructJournal('[2,0,""]\n["+",0,0,"ab",[1,2]]\n'), /invalides/);
});

test('Renaming a note follows its path and preserves an occupied destination', async t => {
  const { recorder, store } = await setup(t);
  recorder.bind('Content/Original.md', EditorState.create({ doc: 'Original' }).doc);
  await recorder.flush();
  recorder.rename('Content/Original.md', 'Content/Renommée.md');
  await recorder.flush();
  assert.equal(await store.read('Content/Original.md'), null);
  assert.equal(reconstructJournal(await store.read('Content/Renommée.md')).text, 'Original');
  recorder.bind('Content/Autre.md', EditorState.create({ doc: 'Autre' }).doc);
  await recorder.flush();
  recorder.rename('Content/Renommée.md', 'Content/Autre.md');
  await assert.rejects(recorder.flush(), /déjà/);
  assert.equal(reconstructJournal(await store.read('Content/Renommée.md')).text, 'Original');
  assert.equal(reconstructJournal(await store.read('Content/Autre.md')).text, 'Autre');
});

test('Seeking keeps replay running at the selected rate and preserves an explicit pause', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const { recording, delays } = replayRecording(encodeRows([[2, 0, ''], ['+', 200, 0, 'abcdef', Array(5).fill(200)]]));
  const player = new ReplayController(recording, { set: setTimeout, clear: clearTimeout, now: Date.now }, delays);
  t.after(() => player.dispose());
  player.setRate(2);
  player.play();
  t.mock.timers.tick(80);
  player.requestSeek(1);
  player.requestSeek(3);
  player.commitSeek();
  assert.equal(player.state.text, 'abc');
  assert.equal(player.state.playing, true);
  t.mock.timers.tick(99);
  assert.equal(player.state.text, 'abc');
  t.mock.timers.tick(1);
  assert.equal(player.state.text, 'abcd');
  player.requestSeek(1);
  t.mock.timers.tick(16);
  assert.equal(player.state.text, 'a');
  t.mock.timers.tick(100);
  assert.equal(player.state.text, 'ab');
  player.pause();
  player.requestSeek(3);
  player.commitSeek();
  t.mock.timers.tick(200);
  assert.equal(player.state.text, 'abc');
  assert.equal(player.state.playing, false);
  player.play();
  player.requestSeek(6);
  player.commitSeek();
  assert.equal(player.state.text, 'abcdef');
  assert.equal(player.state.playing, false);
});

test('Replay changes speed during the current interval and catches up to the selected rate', () => {
  const { recording, delays } = replayRecording(encodeRows([[2, 0, ''],
    ['+', 100, 0, 'abcdef', [100, 100, 100, 100, 100]]]));
  let now = 0, next;
  const clock = { now: () => now, set: (run, delay) => (next = { run, delay }), clear: () => { next = undefined; } };
  const player = new ReplayController(recording, clock, delays);
  try {
    player.setRate(1);
    player.play();
    assert.equal(next.delay, 100);
    now = 60;
    player.setRate(10);
    assert.equal(next.delay, 4);
    now = 85;
    next.run();
    assert.equal(player.state.text, 'abc');
    assert.equal(next.delay, 9);
    player.setRate(0.5);
    assert.equal(next.delay, 180);
    now = 265;
    next.run();
    assert.equal(player.state.text, 'abcd');
  } finally { player.dispose(); }
});

test('Replay holds each long pause in inverse proportion to playback speed, including mid-pause rate changes', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const decoded = replayRecording(encodeRows([[2, 0, ''], ['+', 5000, 0, 'a'], ['+', 5001, 1, 'b']]));
  const player = new ReplayController(decoded.recording, { set: setTimeout, clear: clearTimeout, now: Date.now }, decoded.delays);
  t.after(() => player.dispose());
  player.setRate(10);
  player.play();
  assert.equal(player.state.pauseMs, null, 'Exactly five seconds is not skipped');
  player.pause();
  player.setPauseThreshold(4999);
  player.play();
  assert.equal(player.state.pauseMs, 5000);
  assert.equal(player.state.text, '');
  t.mock.timers.tick(400);
  player.setRate(32);
  t.mock.timers.tick(187);
  assert.equal(player.state.text, '');
  t.mock.timers.tick(1);
  assert.equal(player.state.text, 'a');
  assert.equal(player.state.pauseMs, 5001);
  player.pause();
  assert.equal(player.state.pauseMs, null);
  player.setPauseThreshold(5000);
  player.play();
  assert.equal(player.state.pauseMs, 5001);
  player.setRate(10);
  t.mock.timers.tick(999);
  assert.equal(player.state.text, 'a');
  t.mock.timers.tick(1);
  assert.equal(player.state.text, 'ab');
  assert.equal(player.state.pauseMs, null);
  assert.throws(() => player.setPauseThreshold(0), /invalide/);
  assert.throws(() => player.setPauseThreshold(NaN), /invalide/);
  assert.deepEqual(decoded.delays, [5000, 5001], 'Recorded timings are unchanged');
});

test('Opening, closing and repeated renaming only queue history work until the deferred write', async t => {
  const { recorder, store, io, journals } = await setup(t);
  const calls = [];
  for (const method of ['exists', 'mkdir', 'read', 'append', 'rename']) {
    const original = io[method];
    io[method] = (...args) => { calls.push(method); return original(...args); };
  }
  recorder.bind('Content/Untitled.md', EditorState.create().doc);
  recorder.release('Content/Untitled.md');
  recorder.rename('Content/Untitled.md', 'Content/Essai.md');
  recorder.rename('Content/Essai.md', 'Content/Final.md');
  await Promise.resolve();
  assert.deepEqual(calls, []);
  await recorder.flush();
  assert.equal(await store.read('Content/Untitled.md'), null);
  assert.equal(await store.read('Content/Essai.md'), null);
  assert.equal(reconstructJournal(await store.read('Content/Final.md')).text, '');
  assert.equal((await journals()).length, 1);
  assert.equal(recorder.pending, 0);
});

test('Doomed compares historical text with the final text without inserting future content or splitting Unicode', () => {
  assert.deepEqual(compareDoomed('ab😀cd', 'abcd'), { status: 'ready', ranges: [{ from: 2, to: 4 }] });
  assert.deepEqual(compareDoomed('e\u0301x', 'e\u0301'), { status: 'ready', ranges: [{ from: 2, to: 3 }] });
  assert.deepEqual(compareDoomed('abc', 'abc'), { status: 'ready', ranges: [] });
  assert.deepEqual(compareDoomed('abc', 'abcdef'), { status: 'ready', ranges: [] });
  assert.deepEqual(compareDoomed('abc', ''), { status: 'ready', ranges: [{ from: 0, to: 3 }] });
  assert.deepEqual(compareDoomed('a'.repeat(DOOMED_LIMITS.inputUnits), 'b'), { status: 'unavailable', reason: 'work-limit' });
});

test('Replay strikes the original occurrence from its first character and colors only the subsequent tool replacement', () => {
  const rows = [[2, 0, '', 1], ['+', 0, 0, 'ici ici', Array(6).fill(0)],
    ['e', 0, [[0, 'ici', 'là']], 'insertReplacementText'], ['+', 0, 6, 'x'.repeat(160), Array(159).fill(0)],
    ['b', 0, [[0, 'là', '']]], ['p', 0, [[0, '', 'ici']]]];
  const { recording, toolSteps } = replayRecording(encodeRows(rows));
  const doomed = new DoomedHistory(recording.steps);
  const tools = new ToolHistory(recording.steps, toolSteps);
  for (const sequence of [1, 2, 3, 7, 8, 151, 169, 170, 8, 1, 0]) {
    const expected = sequence === 0 || sequence >= 169 ? [] : [{ from: 0, to: Math.min(sequence < 8 ? 3 : 2, sequence) }];
    assert.deepEqual(doomed.at(sequence), expected);
    assert.deepEqual(tools.at(sequence), sequence >= 8 && sequence < 169 ? [{ from: 0, to: 2 }] : []);
  }
});

test('Doomed marks deletions automatically on opening replay and clears them on closing', async () => {
  const decoded = replayRecording(encodeRows([[2, 0, 'ab😀cd'], ['x', 0, [[2, '😀', '']]]]));
  const player = new ReplayController(decoded.recording, { set: setTimeout, clear: clearTimeout }, decoded.delays);
  const doomed = new DoomedPresentation(async (sequence, steps) => ({ status: 'ready', ranges: new DoomedHistory(steps).at(sequence) }), () => {});
  try {
    doomed.bind(player);
    assert.equal(doomed.display.waiting, true);
    assert.deepEqual(doomed.display.ranges, []);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(doomed.display.ranges, [{ from: 2, to: 4 }]);
    assert.equal(player.state.text, 'ab😀cd');
    player.next();
    assert.deepEqual(doomed.display.ranges, []);
    player.previous();
    assert.deepEqual(doomed.display.ranges, [{ from: 2, to: 4 }]);
    doomed.bind(undefined);
    assert.deepEqual(doomed.display.ranges, []);
    assert.equal(doomed.display.message, '');
  } finally { doomed.dispose(); player.dispose(); }
});

test('Doomed keeps one comparison active and replaces intermediate requests with the current step', async () => {
  const decoded = replayRecording(encodeRows([[2, 0, 'a'], ['+', 0, 1, 'b'], ['+', 0, 2, 'c'], ['+', 0, 3, 'd']]));
  const player = new ReplayController(decoded.recording, { set: setTimeout, clear: clearTimeout }, decoded.delays);
  const requests = [];
  let notifications = 0;
  const doomed = new DoomedPresentation((sequence, steps) => new Promise(resolve => requests.push({ sequence, steps, resolve })), () => notifications++);
  try {
    doomed.bind(player);
    void doomed.display;
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(requests.length, 1);
    player.next();
    void doomed.display;
    player.next();
    void doomed.display;
    assert.equal(requests.length, 1);
    requests[0].resolve({ status: 'ready', ranges: [] });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(requests.map(request => request.sequence), [0, 2]);
    assert.ok(requests.every(request => request.steps === player.recording.steps));
    assert.equal(notifications, 0, 'A stale result does not refresh the current step');
    player.play();
    assert.deepEqual(doomed.display.snapshot, { sequence: 0, text: 'a' });
    player.pause();
    requests[1].resolve({ status: 'ready', ranges: [] });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(notifications, 1);
    assert.equal(doomed.display.message, '');
    assert.equal(player.state.text, 'abc');
  } finally { doomed.dispose(); player.dispose(); }
});

test('The writing timeline keeps Unicode length changes, measured speed and replay positions across cuts', () => {
  const source = encodeRows([[2, 1000, 'a', 1], ['+', 100, 1, '😀b', [400]], ['d', 100, [[1, '😀', '']]],
    ['+', 6000, 2, '!'], ['=', 20_000, 'reprise', 1], ['+', 100, 7, '?!', [200]]]);
  const stats = analyzeWriting(source, 5000);
  const [first, pause, resume] = stats.timeline;
  assert.deepEqual([first.low.characters, first.high.characters, first.last.characters], [1, 3, 2]);
  assert.equal(first.typed * 60_000 / first.typingMs, 150);
  assert.equal(pause.typed, 0);
  assert.equal(pause.typingMs, 0);
  assert.equal(resume.typed * 60_000 / resume.typingMs, 300);
  assert.equal(pause.cutAt - first.last.elapsed, 1000);
  assert.equal(resume.cutAt - pause.last.elapsed, 1000);
  assert.equal(resume.first.time, 20_000);
  assert.equal(resume.first.sequence, 5);
  assert.equal(resume.last.characters, stats.finalCharacters);
  assert.equal(resume.last.sequence, replayRecording(source).recording.steps.length);
});

test('Typing speed pools a short burst after a pause with timed typing before reporting a rate', () => {
  const rows = [[2, 0, '', 1], ['+', 15_964, 0, 'ab', [95]]];
  const short = analyzeWriting(encodeRows(rows), 5000).timeline;
  assert.equal(short.at(-1).last.characters, 2);
  assert.equal(short.at(-1).typed, 1);
  assert.deepEqual(timelineRates(short).samples, []);
  assert.equal(timelineRates(short).median, null);

  rows.push(['+', 9000, 2, 'cdefg', [500, 500, 500, 500]], ['+', 9000, 7, 'hi', [405]]);
  const result = timelineRates(analyzeWriting(encodeRows(rows), 5000).timeline);
  assert.deepEqual(result.rates, [null, 144, 144, 144]);
  assert.deepEqual(result.samples, [144]);
  assert.equal(result.median, 144);
  assert.deepEqual(result.bands.map(band => band.activeMs), [0, 2500, 0, 0, 0]);
});

test('Time in copy-test bands uses actual group durations and unrounded speeds at boundaries', () => {
  const { median, bands } = timelineRates([
    { typed: 10, typingMs: 2000 }, { typed: 10, typingMs: 2002 }, { typed: 0, typingMs: 0 },
    { typed: 20, typingMs: 2000 }, { typed: 20, typingMs: 2000 }
  ]);
  assert.deepEqual(bands.map(band => band.activeMs), [0, 0, 2002, 2000, 4000]);
  assert.equal(median, 450);
  const thresholds = [124, 125, 200, 300, 399, 400, 499, 500, 501];
  const exact = timelineRates(thresholds.map(typed => ({ typed, typingMs: 60000 })));
  assert.deepEqual(exact.bands.map(band => band.activeMs), [60000, 60000, 60000, 120000, 240000]);
  assert.deepEqual(exact.bands.at(-1), { min: 400, max: undefined, level: 'typingLevelExpert', activeMs: 240000 });
});

test('Only keyboard-checked edits contribute to timing in mixed journals', () => {
  const source = encodeRows([[2, 0, ''], ['+', 100, 0, 'ab', [100]], ['@', 1000, 1],
    ['+', 50, 2, 'c'], ['e', 25, [[0, 'a', 'X']], 'input.type'], ['+', 10, 3, 'de', [200]]]);
  const stats = analyzeWriting(source, 5000);
  assert.equal(stats.legacyTypingEdits, 2);
  assert.equal(stats.externalEdits, 1);
  assert.equal(stats.revisions, 0);
  assert.equal(stats.remainingOrigins.external, 1);
  assert.equal(stats.remainingOrigins.typing, 3);
  assert.equal(stats.typingSamples, 1);
  assert.equal(stats.typingMs, 200);
  assert.equal(stats.timeline.reduce((sum, window) => sum + window.typingMs, 0), 200);
  assert.equal(reconstructJournal(source).text, 'Xbcde');
  assert.equal(replayRecording(source).recording.steps.length, 6);
});

test('Replay preserves tool text across typing, deletion, session resumes and seeks', () => {
  const rows = [[2, 0, 'mot', 1], ['e', 0, [[0, 'mot', 'chat']], 'insertReplacementText'],
    ['+', 0, 2, '😀'], ['p', 0, [[0, '', '!']]], ['b', 0, [[2, 'h', '']]],
    ['=', 100, 'Pré !c😀at.', 1], ['e', 0, [[5, 'c', ''], [8, 'a', 'A']]], ['@', 200],
    ['e', 0, [[0, '', '?']], 'input.type']];
  const { recording, toolSteps } = replayRecording(encodeRows(rows));
  assert.deepEqual([...toolSteps], [1, 6]);
  const history = new ToolHistory(recording.steps, toolSteps);
  const ranges = seq => history.at(seq).map(({ from, to }) => [from, to]);
  assert.deepEqual(ranges(1), [[0, 4]]);
  assert.deepEqual(ranges(3), [[1, 3], [5, 7]]);
  assert.deepEqual(ranges(5), [[5, 6], [8, 10]]);
  assert.deepEqual(ranges(7), [[8, 10]]);
  assert.deepEqual(ranges(0), []);
  assert.deepEqual(ranges(4), [[1, 2], [4, 6]]);
  assert.deepEqual(ranges(7), [[8, 10]]);
});

test('Replay locates changes across a gap and keeps their colour when seeking', () => {
  const { recording, toolSteps } = replayRecording(encodeRows([
    [2, 0, 'abc DEF xyz end', 1], ['=', 100, '😀abc def xyz', 1],
    ['+', 20, 0, '!'], ['e', 20, [[7, 'def', 'NEW']], 'insertReplacementText']
  ]));
  const history = new ToolHistory(recording.steps, toolSteps);
  const resumed = sequence => { history.at(sequence); return history.resumed.map(({ from, to }) => [from, to]); };
  assert.deepEqual(resumed(0), []);
  assert.deepEqual(resumed(1), [[0, 2], [6, 9]]);
  assert.deepEqual(history.resume(recording.steps[0]).deletions, [13]);
  assert.deepEqual(resumed(2), [[1, 3], [7, 10]]);
  assert.deepEqual(resumed(3), [[1, 3]]);
  assert.deepEqual(history.at(3), [{ from: 7, to: 10 }]);
  assert.deepEqual(resumed(1), [[0, 2], [6, 9]]);
  assert.deepEqual(resumed(0), []);
});

test('French Typos punctuation is neutral in analysis and replay, including alongside a word replacement', () => {
  const rows = [[2, 0, "l'ami", 1], ['e', 10, [[1, "'", '’']]],
    ['e', 10, [[5, '', '«\u00a0']]], ['e', 10, [[7, '', '\u202f»']]],
    ['e', 10, [[9, '', '’']]], ['e', 10, [[9, '’', '“']], 'insertReplacementText']];
  const source = encodeRows(rows);
  const stats = analyzeWriting(source, 5000);
  assert.equal(stats.externalEdits, 0);
  assert.equal(stats.replacementInputs, 0);
  assert.equal(stats.replacements, 0);
  assert.equal(stats.remainingExternalReplacements, 0);
  const { recording, toolSteps } = replayRecording(source);
  assert.equal(toolSteps.size, 0);
  assert.deepEqual(new DoomedHistory(recording.steps).at(0), []);
  const mixed = encodeRows([[2, 0, "'mot", 1],
    ['e', 0, [[0, "'", '’'], [1, 'mot', 'chat']], 'insertReplacementText'],
    ['e', 0, [[5, '', '!']]], ['b', 0, [[4, 't', '']]]]);
  const result = analyzeWriting(mixed, 5000);
  assert.equal(result.externalEdits, 2);
  assert.equal(result.remainingExternalReplacements, 3);
  assert.equal(result.finalCharacters, 5);
  assert.equal(result.remainingOrigins.external, 4);
  assert.equal(result.externalInserted, 5);
  const replay = replayRecording(mixed);
  assert.deepEqual(new ToolHistory(replay.recording.steps, replay.toolSteps).at(1), [{ from: 1, to: 5 }]);
});

test('French punctuation spacing stays neutral in analysis and replay, including mixed edits', () => {
  for (const space of ['\u00a0', '\u202f']) {
    for (const mark of ['?', ':', ';', '!']) {
      const journal = encodeRows([[2, 0, 'a' + space, 1], ['e', 10, [[2, '', mark]]],
        ['e', 20, [[3, '', space + mark], [3, '', 'z']], 'input.toolbox-correction']]);
      const stats = analyzeWriting(journal, 5000);
      assert.equal(stats.externalEdits, 1);
      assert.equal(stats.externalInserted, 1);
      assert.equal(stats.typingSamples, 0);
      const { recording, toolSteps } = replayRecording(journal);
      assert.deepEqual([...toolSteps], [2]);
      assert.deepEqual(new ToolHistory(recording.steps, toolSteps).at(2), [{ from: 5, to: 6 }]);
      const genuine = analyzeWriting(encodeRows([[2, 0, space, 1], ['+', 10, 1, mark]]), 5000);
      assert.equal(genuine.typedCharacters, 1);
    }
  }
});

test('A paste and a one-click correction keep their text but contribute no typing speed', async t => {
  const { recorder, journals } = await setup(t);
  let state = EditorState.create();
  for (const [from, to, insert, key, action] of [
    [0, 0, 'a', 'a'], [1, 1, 'b', 'b'], [2, 2, ' book', undefined, 'paste'],
    [2, 7, ' two books', undefined, 'replacement'], [12, 12, '!', '!']
  ]) {
    const transaction = state.update({ changes: { from, to, insert }, selection: { anchor: from + insert.length }, userEvent: 'input.type' });
    recorder.observe('Note.md', transaction, key, action);
    state = transaction.state;
  }
  await recorder.flush();
  const [{ text }] = await journals();
  const rows = text.trimEnd().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(rows.map(row => row[0]), [2, '+', 'p', 'e', '+']);
  assert.equal(rows[3][3], 'insertReplacementText');
  rows[1][4] = [2000];
  const stats = analyzeWriting(encodeRows(rows), 5000);
  assert.equal(stats.pastes, 1);
  assert.equal(stats.externalEdits, 1);
  assert.equal(stats.replacementInputs, 1);
  assert.equal(stats.firstExternalSequence, 4);
  assert.equal(stats.externalInserted, 10);
  assert.equal(stats.externalDeleted, 5);
  assert.equal(stats.typedCharacters, 3);
  assert.equal(stats.typingSamples, 1);
  assert.equal(stats.charactersPerMinute, 30);
  assert.equal(timelineRates(stats.timeline).median, 30);
  const window = stats.timeline.at(-1);
  assert.equal(window.last.typingSince, undefined);
  assert.equal(stats.timeline.flatMap(part => part.lastTimed ? [part.lastTimed.sequence] : []).at(-1), 2);
  assert.equal(reconstructJournal(text).text, 'ab two books!');
  const bulk = analyzeWriting(encodeRows([[2, 0, '', 1], ['+', 100, 0, 'a'], ['t', 10, [[0, 'a', 'several words']]]]), 5000);
  assert.equal(bulk.externalEdits, 1);
  assert.equal(bulk.charactersPerMinute, null);
});

test('A large paste remains visible after deleting the selection, including in an older annotated journal', async t => {
  const { recorder, journals } = await setup(t);
  const article = 'Un long article. '.repeat(750);
  const state = EditorState.create();
  const paste = state.update({ changes: { from: 0, insert: article }, userEvent: 'input.paste.plain',
    selection: { anchor: 0, head: article.length } });
  recorder.observe('Note.md', paste);
  recorder.observe('Note.md', paste.state.update({ changes: { from: 0, to: article.length } }), undefined, 'delete');
  await recorder.flush();
  const [{ text }] = await journals();
  assert.deepEqual(text.trimEnd().split('\n').map(line => JSON.parse(line)[0]), [2, 'p', 'd']);
  const saved = encodeRows([[2, 0, '', 1], ['e', 10, [[0, '', article]], 'input.paste.plain'],
    ['e', 10, [[0, article, '']], 'delete.selection']]);
  for (const journal of [text, saved]) {
    const stats = analyzeWriting(journal, 5000);
    assert.equal(stats.finalCharacters, 0);
    assert.equal(stats.pastes, 1);
    assert.equal(stats.pastedCharacters, article.length);
    assert.equal(stats.deletedCharacters, article.length);
    assert.equal(stats.externalEdits, 0);
    assert.equal(stats.charactersPerMinute, null);
    assert.equal(interpretWriting(stats).find(f => f.kind === 'findingLargeInsertionDeleted').sequence, 0);
    assert.equal(replayRecording(journal).toolSteps.size, 0);
  }
});

test('A paste deletion follows its location across edits and resumptions, distinguishing identical copies and cuts', () => {
  const article = 'Article 😀 '.repeat(30);
  const start = [[2, 0, article, 1], ['p', 0, [[article.length, '', article]]]];
  const rows = [...start, ['d', 10, [[0, article, '']]], ['=', 100, 'Préface ' + article, 1]];
  const analyze = tail => analyzeWriting(encodeRows([...rows, ...tail]), 5000);
  assert.equal(analyze([]).largestPasteDeleted, false);
  assert.equal(analyze([['d', 0, [[7, ' ' + article, '']]]]).largestPasteDeleted, true);
  assert.equal(analyze([['x', 0, [[8, article, '']]], ['p', 10, [[0, '', article]]]]).largestPasteDeleted, false);
  assert.equal(analyze([['=', 200, 'Préface ', 1]]).largestPasteDeleted, false);
});

test('Automatic line breaks replay without contributing edits, replacements or writing volume', () => {
  const journal = encodeRows([[2, 0, 'a b', 1], ['e', 10, [[1, ' ', '\n']], 'input'],
    ['e', 10, [[2, '', '?']]], ['e', 10, [[3, 'b', 'bc']], 'input.toolbox-correction']]);
  const stats = analyzeWriting(journal, 5000);
  assert.equal(stats.edits, 2);
  assert.equal(stats.replacements, 1);
  assert.equal(stats.insertedCharacters, 3);
  assert.equal(stats.deletedCharacters, 1);
  assert.equal(reconstructJournal(journal).text, 'a\n?bc');
  assert.deepEqual(stats.corrections, { count: 1, inserted: 2, deleted: 1, firstSequence: 3 });
  assert.equal(stats.externalEdits - stats.corrections.count, 1);
  assert.equal(stats.typingSamples, 0);
  assert.deepEqual([...replayRecording(journal).toolSteps], [2, 3]);
});

test('Enter and automatic line breaks with the same input annotation remain distinguishable', async t => {
  const { recorder, journals } = await setup(t);
  const state = EditorState.create();
  const enter = state.update({ changes: { from: 0, insert: '\n' }, selection: { anchor: 1 }, userEvent: 'input' });
  recorder.observe('Note.md', enter, '\n');
  recorder.observe('Note.md', enter.state.update({ changes: { from: 1, insert: '\n' }, userEvent: 'input' }));
  await recorder.flush();
  const [{ text }] = await journals();
  const stats = analyzeWriting(text, 5000);
  assert.equal(stats.typedCharacters, 1);
  assert.equal(stats.edits, 1);
  assert.equal(stats.insertedCharacters, 1);
  assert.equal(stats.timeline.at(-1).last.characters, 2);
  assert.equal(reconstructJournal(text).text, '\n\n');
});

test('Unmatched edits are reported even when the final text is empty, while gaps and ordinary editor gestures stay separate', () => {
  const rows = [[2, 0, 'old'], ['e', 10, [[0, 'old', 'older']], 'input.type'],
    ['=', 100, 'word', 1], ['p', 10, [[4, '', '!']]], ['u', 10, [[4, '!', '']]],
    ['i', 10, [[4, '', 'é']]], ['b', 10, [[4, 'é', '']]], ['e', 10, [[0, 'word', '']]]];
  const stats = analyzeWriting(encodeRows(rows), 5000);
  assert.equal(stats.unknownEdits, 1);
  assert.equal(stats.externalEdits, 1);
  assert.equal(stats.externalInserted, 0);
  assert.equal(stats.externalDeleted, 4);
  assert.equal(stats.finalCharacters, 0);
  assert.equal(stats.firstExternalSequence, replayRecording(encodeRows(rows)).recording.steps.length);
});

test('Distributions include repeated values in interpolated quantiles and unscaled MAD', () => {
  const distribution = new Distribution();
  assert.equal(distribution.summary(), null);
  for (const value of [400, 100, 200, 100]) distribution.add(value);
  const summary = distribution.summary();
  assert.deepEqual({ ...summary, p90: Math.round(summary.p90) }, { count: 4, median: 150, p10: 100, p25: 100, p75: 250, p90: 340, iqr: 150, mad: 50 });
  const single = new Distribution();
  single.add(0);
  assert.deepEqual(single.summary(), { count: 1, median: 0, p10: 0, p25: 0, p75: 0, p90: 0, iqr: 0, mad: 0 });
  const bounded = new Distribution();
  for (let value = 0; value < 65_536; value++) bounded.add(value);
  assert.equal(bounded.summary().count, 65_536);
  bounded.add(0);
  assert.equal(bounded.summary().count, 65_537);
  bounded.add(65_536);
  assert.equal(bounded.summary(), null);
});

test('Burst distributions exclude leading delays and break at copies, long pauses and capture restarts', () => {
  const stats = analyzeWriting(encodeRows([[2, 0, '', 1], ['+', 0, 0, 'a😀b', [100, 300]], ['c', 100, [[0, 1]]],
    ['+', 200, 4, 'c'], ['+', 6000, 5, 'd'], ['@', 10000, 1], ['+', 0, 6, 'e']]), 5000);
  assert.equal(stats.bursts, 4);
  assert.equal(stats.burstLengths.count, 4);
  assert.equal(stats.burstLengths.median, 1);
  assert.equal(stats.burstDurations.median, 0);
  assert.equal(stats.typingIntervals.median, 200);
  assert.equal(stats.typingIntervals.count, stats.typingSamples);
  assert.equal(stats.pauseDurations.median, 6000);
  assert.equal(stats.pauseDurations.count, stats.pauses);
  assert.equal(stats.burstLengths.count, stats.bursts);
});

test('Revision transitions and line returns point to Replay steps across grouped Unicode, copies and imports', () => {
  const source = encodeRows([[2, 1000, 'a\nb\nc'], ['+', 100, 5, '😀!', [200]], ['+', 50, 0, 'XY', [70]],
    ['d', 100, [[0, 'X', '']]], ['+', 100, 9, 'z'], ['@', 5000], ['+', 10, 0, 'Q'],
    ['=', 6000, 'one\ntwo'], ['=', 6100, 'one\ntwo'], ['c', 10, [[0, 1]]], ['+', 10, 7, '!'], ['+', 10, 0, 'R']]);
  const stats = analyzeWriting(source, 5000);
  assert.equal(stats.draftToRevision, 2);
  assert.equal(stats.revisionToDraft, 1);
  assert.equal(stats.backwardReturns, 2);
  assert.deepEqual(stats.largestReturn, { sequence: 3, time: 1350, fromLine: 3, toLine: 1 });
  assert.deepEqual(stats.phases.map(phase => phase.sequence), [1, 3, 6, 7, 9, 10]);
  assert.equal(interpretWriting(stats).find(finding => finding.sequence !== undefined).sequence, 3);
  const { recording, delays } = replayRecording(source);
  const player = new ReplayController(recording, { set: setTimeout, clear: clearTimeout }, delays);
  try {
    player.select(stats.largestReturn.sequence);
    assert.equal(player.state.text, 'Xa\nb\nc😀!');
    player.select(stats.phases.at(-1).sequence);
    assert.equal(player.state.text, 'Rone\ntwo!');
  } finally { player.dispose(); }
  const paused = analyzeWriting(encodeRows([[2, 0, 'a'], ['+', 100, 1, 'b'], ['t', 6000, [[0, 'a', 'X']]], ['+', 100, 2, 'c']]), 5000);
  assert.equal(paused.draftToRevision, 0);
  assert.equal(paused.revisionToDraft, 1);
});

test('Analysis separates elapsed time, active intervals, typing speed, pauses and unobserved gaps', () => {
  const source = encodeRows([[2, 100000, '', 1], ['+', 0, 0, 'a'], ['+', 100, 1, '😀'], ['+', 6000, 3, 'b'],
    ['p', 200, [[4, '', 'COLLE']]], ['@', 200000, 1], ['+', 100, 9, 'c']]);
  const stats = analyzeWriting(source, 5000);
  assert.equal(stats.calendarMs, 100100);
  assert.equal(stats.recordedMs, 6400);
  assert.equal(stats.activeMs, 400);
  assert.equal(stats.typingMs, 100);
  assert.equal(stats.pauseMs, 6000);
  assert.equal(stats.outsideCaptureMs, 93700);
  assert.equal(stats.typedCharacters, 4);
  assert.equal(stats.typingSamples, 1);
  assert.equal(stats.charactersPerMinute, 600);
  assert.equal(stats.conventionalWordsPerMinute, 120);
  assert.equal(stats.intervalVariation, null);
  assert.equal(stats.pastes, 1);
  assert.equal(stats.pastedCharacters, 5);
  assert.equal(stats.pasteShare, 5 / 9);
  assert.equal(stats.finalCharacters, 9);
  assert.equal(stats.activeMs + stats.pauseMs, stats.recordedMs);
  assert.equal(stats.endAdditions, 5);
  assert.equal(stats.revisions, 0);
  assert.equal(stats.phaseCount, 4);
  assert.deepEqual(stats.phases.map(phase => phase.kind), ['draft', 'draft', 'paste', 'draft']);
  assert.equal(stats.phases[0].typingMs, 100);
  assert.equal(stats.phases[0].measuredCharacters, 1);
  assert.deepEqual(stats.remainingOrigins, { typing: 4, paste: 5, imported: 0, composition: 0, restored: 0, external: 0, other: 0 });
  assert.equal(stats.shortInsertions, 1);
  assert.equal(stats.largeInsertions, 0);
  assert.equal(interpretWriting(stats)[0].kind, 'findingShortInsertionsText');
});

test('Analysis does not assign a speed to zero-delay bursts, pastes or IME; revisions and imports remain distinct', () => {
  const source = encodeRows([[2, 0, 'ab', 1], ['+', 0, 2, 'c'], ['+', 0, 3, 'd'],
    ['t', 100, [[1, 'b', 'X']]], ['i', 100, [[0, 'a', 'à']]], ['u', 100, [[1, 'X', 'b']]],
    ['=', 1000, 'Extérieur', 1], ['c', 100, [[0, 1]]]]);
  const stats = analyzeWriting(source, 5000);
  assert.equal(stats.initialCharacters, 2);
  assert.equal(stats.compositions, 1);
  assert.equal(stats.undo, 1);
  assert.equal(stats.replacements, 3);
  assert.equal(stats.interiorEdits, 3);
  assert.equal(stats.importedStates, 1);
  assert.equal(stats.copies, 1);
  assert.equal(stats.finalCharacters, 9);
  assert.equal(stats.revisions, 3);
  assert.equal(stats.endAdditions, 2);
  assert.deepEqual(stats.phases.map(phase => phase.kind), ['draft', 'revision']);
  assert.equal(analyzeWriting(encodeRows([[2, 0, '', 1], ['+', 0, 0, 'a'], ['+', 0, 1, 'b']]), 5000).charactersPerMinute, null);
  assert.throws(() => analyzeWriting(source, 0), /invalide/);
  assert.equal(analyzeWriting(source + '["interrompu"', 5000).incompleteTail, true);
  assert.deepEqual(stats.remainingOrigins, { typing: 0, paste: 0, imported: 9, composition: 0, restored: 0, external: 0, other: 0 });
  assert.equal(interpretWriting(stats)[0].kind, 'findingUncertainText');
});

test('Final attribution follows paste edits, Unicode, atomic ranges and undo without inventing restored origins', () => {
  const rows = [[2, 0, 'ab😀cd', 1], ['p', 0, [[2, '', 'XY']]], ['+', 100, 3, 'z'], ['d', 100, [[4, 'Y', '']]],
    ['t', 100, [[0, 'a', 'Q'], [7, 'd', 'Q']]], ['u', 100, [[0, 'Q', 'a']]], ['@', 1000, 1], ['c', 100, [[0, 1]]]];
  const stats = analyzeWriting(encodeRows(rows), 5000);
  assert.equal(reconstructJournal(encodeRows(rows)).text, 'abXz😀cQ');
  assert.deepEqual(stats.remainingOrigins, { typing: 2, paste: 1, imported: 3, composition: 0, restored: 1, external: 0, other: 0 });
  assert.equal(Object.values(stats.remainingOrigins).reduce((sum, count) => sum + count, 0), stats.finalCharacters);
  assert.equal(stats.pastedTextChanged, true);
  assert.ok(interpretWriting(stats).every(finding => finding.kind !== 'findingLargeInsertionText'));
  const resumed = analyzeWriting(encodeRows([...rows, ['=', 2000, 'fin', 1], ['+', 100, 3, '!']]), 5000);
  assert.deepEqual(resumed.remainingOrigins, { typing: 1, paste: 0, imported: 3, composition: 0, restored: 0, external: 0, other: 0 });
  const empty = analyzeWriting(encodeRows([...rows, ['d', 100, [[0, 'abXz😀cQ', '']]]]), 5000);
  assert.equal(Object.values(empty.remainingOrigins).reduce((sum, count) => sum + count, 0), 0);
  assert.deepEqual(interpretWriting(empty), []);
});

test('Internal copies, cut/paste and drag moves retain the source attribution', () => {
  const rows = [[2, 0, '', 1], ['+', 10, 0, 'abcd', [10, 10, 10]], ['c', 10, [[0, 2]]], ['p', 10, [[4, '', 'ab']]],
    ['x', 10, [[2, 'cd', '']]], ['p', 10, [[0, '', 'cd']]], ['m', 10, [[0, 'cd', ''], [6, '', 'cd']]]];
  const stats = analyzeWriting(encodeRows(rows), 5000);
  assert.equal(reconstructJournal(encodeRows(rows)).text, 'ababcd');
  assert.equal(stats.internalCopies, 1);
  assert.equal(stats.internalMoves, 2);
  assert.equal(stats.shortInsertions, 0);
  assert.equal(stats.largeInsertions, 0);
  assert.deepEqual(stats.remainingOrigins, { typing: 6, paste: 0, imported: 0, composition: 0, restored: 0, external: 0, other: 0 });
  assert.ok(interpretWriting(stats).some(finding => finding.kind === 'findingInternalReuseText'));
});

test('Numerous short references are not combined into a large insertion finding', () => {
  const rows = [[2, 0, '']];
  let position = 0;
  for (let index = 0; index < 100; index++) {
    const reference = `Référence ${index}; `;
    rows.push(['p', 10, [[position, '', reference]]]);
    position += reference.length;
  }
  const stats = analyzeWriting(encodeRows(rows), 5000);
  assert.equal(stats.shortInsertions, 100);
  assert.equal(stats.largeInsertions, 0);
  assert.equal(interpretWriting(stats)[0].kind, 'findingShortInsertionsText');
  assert.ok(interpretWriting(stats).every(finding => finding.kind !== 'findingLargeInsertionText' && finding.kind !== 'findingPastedText'));
});

test('Fragmented attribution stops at its work budget without discarding general analysis', () => {
  const rows = [[2, 0, '']];
  for (let index = 0; index < 1100; index++) rows.push(['p', 0, [[index * 2, '', 'p']]], ['+', 1, index * 2 + 1, 't']);
  const stats = analyzeWriting(encodeRows(rows), 5000);
  assert.equal(stats.finalCharacters, 2200);
  assert.equal(stats.remainingOrigins, null);
  assert.equal(stats.pastedTextChanged, null);
  assert.deepEqual(interpretWriting(stats), [], 'No origin breakdown is reported when attribution is unavailable');
});

test('Unobserved corrections preserve the attribution of unchanged text between separate replacements', () => {
  const rows = [[2, 0, '', 1], ['+', 100, 0, 'abcd😀efgh', Array(8).fill(100)], ['=', 1000, 'abXd😀efYh', 1]];
  const stats = analyzeWriting(encodeRows(rows), 5000);
  assert.deepEqual(stats.remainingOrigins, { typing: 7, paste: 0, imported: 2, composition: 0, restored: 0, external: 0, other: 0 });
  assert.deepEqual(stats.snapshotChanges, { compared: 1, inserted: 2, deleted: 2 });
  assert.equal(interpretWriting(stats)[0].kind, 'findingTypedText');
  const ambiguous = analyzeWriting(encodeRows([[2, 0, '', 1], ['+', 100, 0, 'ab', [100]], ['=', 1000, 'ba', 1]]), 5000);
  assert.deepEqual(ambiguous.remainingOrigins, { typing: 1, paste: 0, imported: 1, composition: 0, restored: 0, external: 0, other: 0 });
});

test('Changes across recording gaps exclude URLs, count Unicode characters and retain partial coverage', () => {
  const rows = [[2, 0, 'abc https://example.com/a', 1], ['=', 100, 'a😀c https://example.com/bigger', 1],
    ['=', 200, 'a😀c https://example.com/c', 1], ['=', 300, 'x'.repeat(DOOMED_LIMITS.inputUnits), 1]];
  const stats = analyzeWriting(encodeRows(rows), 5000);
  assert.equal(stats.importedStates, 3);
  assert.deepEqual(stats.snapshotChanges, { compared: 2, inserted: 1, deleted: 1 });
  assert.equal(stats.corrections.count + stats.typedCharacters, 0);
});

test('Unfocused replacements keep their text and replay position without inventing a tool identity', async t => {
  const { recorder, journals } = await setup(t);
  let state = EditorState.create({ doc: 'Ils sont ici.' });
  for (const spec of [
    { changes: { from: 4, to: 8, insert: 'restent' } },
    { changes: { from: 4, to: 11, insert: 'étaient' }, userEvent: 'input.toolbox-correction' },
    { changes: { from: 11, insert: '\n' }, userEvent: 'input' }
  ]) {
    const transaction = state.update(spec);
    recorder.observe('Note.md', transaction, undefined, 'unfocused');
    state = transaction.state;
  }
  await recorder.flush();
  const [{ text }] = await journals();
  const stats = analyzeWriting(text, 5000);
  assert.equal(stats.unfocusedEdits, 1);
  assert.equal(stats.firstUnfocusedSequence, 1);
  assert.deepEqual(stats.toolboxCorrections, { count: 1, inserted: 7, deleted: 7 });
  assert.equal(stats.corrections.count, 1);
  assert.equal(stats.typedCharacters, 0);
  assert.deepEqual(stats.replacementExamples, [{ before: 'sont', after: 'restent', sequence: 0, resumed: false }]);
  assert.deepEqual([...replayRecording(text).toolSteps], [1, 2]);
  const resumed = analyzeWriting(encodeRows([[2, 0, 'Ils sont ici.', 1], ['=', 1000, 'Ils étaient ici.', 1]]), 5000);
  assert.deepEqual(resumed.replacementExamples, [{ before: 'sont', after: 'étaient', sequence: 0, resumed: true }]);
  assert.equal(resumed.unfocusedEdits + resumed.corrections.count, 0);
});

test('Typing before trailing whitespace extends the text, while a return to existing words is a revision', () => {
  const stats = analyzeWriting(encodeRows([[2, 0, 'note\n\n'], ['+', 100, 4, 's'], ['+', 100, 0, 'X']]), 5000);
  assert.equal(stats.endAdditions, 1);
  assert.equal(stats.revisions, 1);
  assert.equal(stats.interiorEdits, 1);
  assert.deepEqual(stats.phases.map(phase => phase.kind), ['draft', 'revision']);
});

test('Analysis separates revisions after pauses and retains the largest character-volume sequences in chronological order', () => {
  const rows = [[2, 0, 'a']];
  for (let index = 0; index < 12; index++) rows.push(['t', 6000, [[0, index % 2 ? 'b' : 'a', index % 2 ? 'a' : 'b']]]);
  rows.push(['p', 100, [[1, '', 'x'.repeat(100)]]], ['@', 100000], ['t', 100, [[0, 'a', 'b']]]);
  const stats = analyzeWriting(encodeRows(rows), 5000);
  assert.equal(stats.revisionsAfterPause, 12);
  assert.equal(stats.revisions, 13);
  assert.equal(stats.phaseCount, 14);
  assert.equal(stats.phases.length, 8);
  assert.deepEqual(stats.phases.map(phase => phase.start), [6000, 12000, 18000, 24000, 30000, 36000, 42000, 72100]);
  assert.equal(stats.phases.at(-1).kind, 'paste');
  assert.equal(stats.phases.at(-1).inserted, 100);
});

test('Closing replay cancels pending results and reopening recomputes deleted passages', async () => {
  const decoded = replayRecording(encodeRows([[2, 0, 'ab'], ['x', 0, [[1, 'b', '']]]]));
  const player = new ReplayController(decoded.recording, { set: setTimeout, clear: clearTimeout }, decoded.delays);
  const requests = [];
  let notifications = 0;
  const doomed = new DoomedPresentation(() => new Promise(resolve => requests.push(resolve)), () => notifications++);
  try {
    doomed.bind(player);
    void doomed.display;
    await new Promise(resolve => setImmediate(resolve));
    doomed.bind(undefined);
    requests[0]({ status: 'ready', ranges: [{ from: 1, to: 2 }] });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(notifications, 0);
    assert.equal(doomed.display.message, '');
    doomed.bind(player);
    void doomed.display;
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(requests.length, 2);
    requests[1]({ status: 'ready', ranges: [{ from: 1, to: 2 }] });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(doomed.display.ranges, [{ from: 1, to: 2 }]);
  } finally { doomed.dispose(); player.dispose(); }
});

test('Portable export validates receipts, separates uncovered edits and replays without a vault', async () => {
  const { DetachedTimestampFile, OpSHA256, makePending, makeBitcoin } = require('@otskit/core');
  const { createHash } = require('node:crypto');
  const { makeRecordingExport, validateRecordingExport } = require('./recording-fixture.cjs');
  const hash = bytes => createHash('sha256').update(bytes).digest();
  const encode = text => new TextEncoder().encode(text).buffer;
  const note = 'Article.md';
  const first = encodeRows([[2, 0, ''], ['+', 200, 0, 'É']]);
  const second = first + encodeRows([['+', 100, 1, 'à']]);
  const journal = second + encodeRows([['+', 500, 2, '!']]);
  const headers = new Map();
  function checkpoint(bytes, height) {
    const receipt = DetachedTimestampFile.fromBytes(new OpSHA256(), new Uint8Array(bytes));
    const header = Buffer.alloc(80);
    header.set(receipt.fileDigest(), 36);
    header.writeUInt32LE(1600000000, 68);
    const block = hash(hash(header)).reverse().toString('hex');
    headers.set('/api/block-height/' + height, block);
    headers.set('/api/block/' + block + '/header', header.toString('hex'));
    receipt.timestamp.addAttestation(makeBitcoin(height));
    return { block, entry: { manifest: new TextDecoder().decode(bytes), receipt: Buffer.from(receipt.serializeToBytes()).toString('base64') } };
  }
  const read = async url => {
    const parsed = new URL(url);
    assert.equal(parsed.origin, 'https://blockstream.info');
    return headers.get(parsed.pathname);
  };
  const manifest1 = await makeCheckpoint(note, encode(first), null);
  const a = checkpoint(manifest1, 150);
  const manifest2 = await makeCheckpoint(note, encode(second), manifest1, a.block);
  const b = checkpoint(manifest2, 160);
  const check = (bundle, fetch = read) => validateRecordingExport(JSON.stringify(bundle), fetch);
  const pack = await makeRecordingExport(note, journal, [a.entry, b.entry]);
  const report = await check(pack);
  assert.deepEqual(report.proofs.map(row => row.block.height), [150, 160]);
  assert.equal(report.journalSHA256, hash(journal).toString('hex'));
  assert.deepEqual(await validateRecordingExport(pack, read), report);
  assert.equal(report.verifiedEvents, 3);
  assert.equal(report.events, 4);
  const { recording, delays } = replayRecording(report.journal);
  assert.equal(new ReplayController(recording, { set: setTimeout, clear: clearTimeout }, delays).finalText, 'Éà!');
  assert.equal(analyzeWriting(report.journal, 5000).lastTime, 800);
  const offline = await check(pack, async () => { throw Error('offline'); });
  assert.equal(offline.verifiedEvents, 0);
  assert.deepEqual(offline.proofs.map(row => row.status), ['unavailable', 'unavailable']);
  await assert.rejects(check({ ...pack, journal: journal + '\n' }));
  await assert.rejects(check(await makeRecordingExport(note, journal.replace('É', 'E'), pack.checkpoints)));
  await assert.rejects(check({ ...pack, checkpoints: [b.entry] }));
  await assert.rejects(check({ ...pack, checkpoints: [{ ...a.entry, receipt: b.entry.receipt }] }));
  const wrongLink = await makeCheckpoint(note, encode(second), manifest1, 'f'.repeat(64));
  await assert.rejects(check({ ...pack, checkpoints: [a.entry, checkpoint(wrongLink, 180).entry] }));
  await assert.rejects(check({ ...pack, checkpoints: [a.entry, checkpoint(manifest2, 149).entry] }));
  const pending = DetachedTimestampFile.fromBytes(new OpSHA256(), new Uint8Array(manifest1));
  pending.timestamp.addAttestation(makePending('https://example.invalid'));
  let queries = 0;
  const receipt = Buffer.from(pending.serializeToBytes()).toString('base64');
  const waiting = await check({ ...pack, checkpoints: [{ ...a.entry, receipt }] }, async () => { queries++; throw Error(); });
  assert.equal(queries, 0);
  assert.equal(waiting.proofs[0].status, 'pending');
  assert.equal(waiting.verifiedEvents, 0);
  assert.equal((await check({ ...pack, checkpoints: [] })).verifiedEvents, 0);
  await assert.rejects(makeRecordingExport(note, journal.trimEnd(), []));
  const truncated = journal.trimEnd();
  await assert.rejects(check({ ...pack, journal: truncated, journalSHA256: hash(truncated).toString('hex') }));
});

test('A pasted web address has zero writing volume, including edits and cuts inside it', () => {
  const url = 'https://exemple.fr/' + 'a'.repeat(250) + '?q=😀';
  const base = 'Une source : ';
  const mixed = 'Voir (' + url + '), puis lire.';
  const outside = 'Voir (), puis lire.';
  const start = base.length + mixed.indexOf(url);
  const end = start + url.length;
  const rows = [[2, 0, base, 1], ['p', 100, [[base.length, '', mixed]]],
    ['e', 100, [[end - 2, '😀', '🙂']], 'insertReplacementText'], ['c', 10, [[start, end]]],
    ['x', 10, [[start, url.replace('😀', '🙂'), '']]], ['p', 10, [[start, '', url]]]];
  const journal = encodeRows(rows);
  const stats = analyzeWriting(journal, 5000);
  assert.equal(stats.finalCharacters, base.length + outside.length);
  assert.equal(stats.timeline.at(-1).last.characters, stats.finalCharacters);
  assert.equal(stats.insertedCharacters, outside.length);
  assert.equal(stats.deletedCharacters, 0);
  assert.equal(stats.pastes, 1);
  assert.equal(stats.pastedCharacters, outside.length);
  assert.equal(stats.largestPasteCharacters, outside.length);
  assert.equal(stats.largeInsertions, 0);
  assert.equal(stats.shortInsertions, 1);
  assert.equal(stats.cuts + stats.copies + stats.externalEdits, 0);
  assert.equal(stats.remainingOrigins.paste, outside.length);
  assert.equal(stats.remainingExternalReplacements, 0);
  assert.equal(stats.pastedTextChanged, false);
  assert.equal(reconstructJournal(journal).text, base + mixed);
});

test('URL typing across flushes, imported Markdown links, and edits crossing URL boundaries', () => {
  const url = 'https://exemple.xyz/a_(b)?x=1#c';
  const initial = '[Titre](' + url + ') ';
  const typed = '😀 www.exemple.fr/page oui';
  let pos = initial.length;
  const rows = [[2, 0, initial, 1]];
  for (const point of typed) {
    rows.push(['+', 100, pos, point]);
    pos += point.length;
  }
  const stats = analyzeWriting(rows.map(row => JSON.stringify(row) + '\n').join(''), 5000);
  assert.equal(stats.initialCharacters, '[Titre]() '.length);
  assert.equal(stats.typedCharacters, [...'😀  oui'].length);
  assert.equal(stats.typingSamples, 4);
  assert.equal(stats.timeline.at(-1).last.sequence, [...typed].length);
  assert.equal(stats.finalCharacters, stats.initialCharacters + stats.typedCharacters);
  assert.equal(stats.remainingOrigins.typing, stats.typedCharacters);
  const more = analyzeWriting(encodeRows([[2, 0, 'abc', 1], ['p', 0, [[0, '', 'https://']]],
    ['p', 0, [[11, '', ' fiche.md.']]], ['e', 0, [[0, 'https://', ''], [12, 'fiche', 'note']]],
    ['=', 200, 'fin https://exemple.org/p', 1]]), 5000);
  assert.equal(more.timeline.at(-1).last.characters, more.finalCharacters);
  assert.equal(more.finalCharacters, 'fin '.length);
});
