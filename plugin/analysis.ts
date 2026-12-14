import { t, getLocale, type MessageKey } from './i18n';
import { automaticQuote, frenchSpacing, journalInput, type Change } from './journal';
import { Text } from '@codemirror/state';
import { AddressMask, characters, readWritingJournal, withoutAddresses } from './analysis-urls';
import { compareTextChanges, DOOMED_LIMITS } from './replay/doomed';
import { Distribution, type DistributionSummary } from './statistics';
import { WritingTimeline, type TimelineWindow } from './timeline';

export interface WritingPhase {
  kind: 'draft' | 'revision' | 'paste' | 'move' | 'reuse' | 'external' | 'other';
  start: number;
  end: number;
  edits: number;
  inserted: number;
  deleted: number;
  typingMs: number;
  measuredCharacters: number;
  sequence: number;
}

type InputOrigin = 'typing' | 'paste' | 'imported' | 'composition' | 'restored' | 'external' | 'other';
type OriginPart = { units: number; kind: InputOrigin | 'externalReplacement' };
export const SHORT_FRAGMENT_LIMIT = 200;

export interface WritingAnalysis {
  firstTime: number;
  lastTime: number;
  calendarMs: number;
  recordedMs: number;
  activeMs: number;
  typingMs: number;
  pauseMs: number;
  longestPauseMs: number;
  outsideCaptureMs: number;
  pauses: number;
  segments: number;
  days: number;
  edits: number;
  initialCharacters: number;
  finalCharacters: number;
  insertedCharacters: number;
  deletedCharacters: number;
  typedCharacters: number;
  typingSamples: number;
  charactersPerMinute: number | null;
  conventionalWordsPerMinute: number | null;
  intervalMeanMs: number | null;
  intervalDeviationMs: number | null;
  intervalVariation: number | null;
  bursts: number;
  longestBurstCharacters: number;
  replacements: number;
  interiorEdits: number;
  pastes: number;
  pastedCharacters: number;
  largestPasteCharacters: number;
  pasteShare: number | null;
  cuts: number;
  copies: number;
  undo: number;
  redo: number;
  compositions: number;
  unknownEdits: number;
  externalEdits: number;
  externalInserted: number;
  externalDeleted: number;
  corrections: { count: number; inserted: number; deleted: number; firstSequence: number | null };
  toolboxCorrections: { count: number; inserted: number; deleted: number };
  unfocusedEdits: number;
  firstUnfocusedSequence: number | null;
  replacementExamples: { before: string; after: string; sequence: number; resumed: boolean }[];
  remainingExternalReplacements: number | null;
  firstExternalSequence: number | null;
  replacementInputs: number;
  legacyTypingEdits: number;
  importedStates: number;
  snapshotChanges: { compared: number; inserted: number; deleted: number };
  clockRegressions: number;
  incompleteTail: boolean;
  pauseThresholdMs: number;
  endAdditions: number;
  revisions: number;
  revisionsAfterPause: number;
  phaseCount: number;
  phases: WritingPhase[];
  remainingOrigins: Record<InputOrigin, number> | null;
  pastedTextChanged: boolean | null;
  internalMoves: number;
  internalCopies: number;
  shortInsertions: number;
  largeInsertions: number;
  largestUnattributedInsertion: number;
  largestPasteSequence: number;
  largestPasteDeleted: boolean;
  typingIntervals: DistributionSummary | null;
  burstLengths: DistributionSummary | null;
  burstDurations: DistributionSummary | null;
  pauseDurations: DistributionSummary | null;
  draftToRevision: number;
  revisionToDraft: number;
  backwardReturns: number;
  largestReturn: { sequence: number; time: number; fromLine: number; toLine: number } | null;
  timeline: TimelineWindow[];
}

function atWritingEnd(position: number, before: Text): boolean {
  for (const part of before.iterRange(position)) if (/\S/.test(part)) return false;
  return true;
}

export function analyzeWriting(source: string, pauseThresholdMs: number): WritingAnalysis {
  if (!Number.isFinite(pauseThresholdMs) || pauseThresholdMs <= 0) throw new Error(t('invalidPauseThreshold'));
  const timeline = new WritingTimeline();
  const stats: WritingAnalysis = {
    firstTime: Infinity, lastTime: 0, calendarMs: 0, recordedMs: 0, activeMs: 0, typingMs: 0,
    pauseMs: 0, longestPauseMs: 0, outsideCaptureMs: 0, pauses: 0, segments: 0, days: 0, edits: 0,
    initialCharacters: 0, finalCharacters: 0, insertedCharacters: 0, deletedCharacters: 0, typedCharacters: 0,
    typingSamples: 0, charactersPerMinute: null, conventionalWordsPerMinute: null, intervalMeanMs: null,
    intervalDeviationMs: null, intervalVariation: null, bursts: 0, longestBurstCharacters: 0,
    replacements: 0, interiorEdits: 0, pastes: 0, pastedCharacters: 0, largestPasteCharacters: 0,
    pasteShare: null, cuts: 0, copies: 0, undo: 0, redo: 0, compositions: 0, unknownEdits: 0, externalEdits: 0, replacementInputs: 0, legacyTypingEdits: 0,
    externalInserted: 0, externalDeleted: 0, corrections: { count: 0, inserted: 0, deleted: 0, firstSequence: null },
    toolboxCorrections: { count: 0, inserted: 0, deleted: 0 }, unfocusedEdits: 0, firstUnfocusedSequence: null, replacementExamples: [],
    remainingExternalReplacements: null, firstExternalSequence: null,
    importedStates: 0, snapshotChanges: { compared: 0, inserted: 0, deleted: 0 }, clockRegressions: 0, incompleteTail: false, pauseThresholdMs,
    endAdditions: 0, revisions: 0, revisionsAfterPause: 0, phaseCount: 0, phases: [],
    remainingOrigins: null, pastedTextChanged: false, internalMoves: 0, internalCopies: 0,
    shortInsertions: 0, largeInsertions: 0, largestUnattributedInsertion: 0, largestPasteSequence: 0, largestPasteDeleted: false,
    typingIntervals: null, burstLengths: null, burstDurations: null, pauseDurations: null,
    draftToRevision: 0, revisionToDraft: 0, backwardReturns: 0, largestReturn: null, timeline: timeline.windows
  };
  let pasteRange: { from: number; to: number } | undefined;
  // Only an observed deletion covering the intact passage establishes its removal.
  const followPaste = (from: number, removed: number, inserted: number, deletion = false) => {
    if (!pasteRange || (!removed && !inserted)) return;
    const to = from + removed;
    if (to <= pasteRange.from) {
      pasteRange.from += inserted - removed;
      pasteRange.to += inserted - removed;
    } else if (from < pasteRange.to) {
      stats.largestPasteDeleted = deletion && from <= pasteRange.from && to >= pasteRange.to;
      pasteRange = undefined;
    }
  };
  let origins: OriginPart[] | null = [];
  let clipboard: { text: string; parts: OriginPart[] | null; cut: boolean } | undefined;
  let originWork = 0;
  const originWorkLimit = 1_000_000;
  const attribute = (from: number, to: number, units: number, kind: OriginPart['kind'], reused?: OriginPart[] | null, countPasteChange = true) => {
    if (origins === null) return;
    originWork += origins.length;
    // Bound fragmented attribution work independently of journal length.
    if (originWork > originWorkLimit) { origins = null; stats.pastedTextChanged = null; return; }
    const next: NonNullable<typeof origins> = [];
    const append = (units: number, kind: OriginPart['kind']) => {
      if (units <= 0) return;
      const last = next[next.length - 1];
      if (last?.kind === kind) last.units += units;
      else next.push({ units, kind });
    };
    const insert = () => {
      if (reused) for (const part of reused) append(part.units, part.kind);
      else append(units, kind);
    };
    let position = 0, inserted = false;
    for (const part of origins) {
      const end = position + part.units;
      if (countPasteChange && part.kind === 'paste' && (to > from && from < end && to > position || units > 0 && from > position && from < end)) stats.pastedTextChanged = true;
      append(Math.min(end, from) - position, part.kind);
      if (!inserted && end >= from) { insert(); inserted = true; }
      append(end - Math.max(position, to), part.kind);
      position = end;
    }
    if (!inserted) insert();
    if (next.length > 4096) { origins = null; stats.pastedTextChanged = null; }
    else origins = next;
  };
  const copied = (ranges: [number, number][], before: Text, cut: boolean) => {
    const text = ranges.map(([from, to]) => before.sliceString(Math.min(from, to), Math.max(from, to))).join('\n');
    let parts: OriginPart[] | null = origins === null ? null : [];
    for (let index = 0; index < ranges.length && parts; index++) {
      if (index) parts.push({ units: 1, kind: 'other' });
      const from = Math.min(...ranges[index]), to = Math.max(...ranges[index]);
      let position = 0;
      for (const part of origins ?? []) {
        if (++originWork > originWorkLimit) { origins = null; parts = null; stats.pastedTextChanged = null; break; }
        const end = position + part.units, units = Math.min(to, end) - Math.max(from, position);
        if (units > 0) parts.push({ units, kind: part.kind });
        position = end;
        if (position >= to) break;
      }
      if (parts && parts.length > 4096) parts = null;
    }
    return { text, parts, cut };
  };
  const importSnapshot = (before: string, after: string, existingDiff?: ReturnType<typeof compareTextChanges>) => {
    if (before === after) return;
    originWork += before.length + after.length;
    if (originWork > originWorkLimit) { origins = null; stats.pastedTextChanged = null; }
    if (origins === null && !pasteRange) return;
    const splice = (from: number, to: number, units: number) => {
      followPaste(from, to - from, units);
      attribute(from, to, units, 'imported');
    };
    const changes = existingDiff === undefined ? compareTextChanges(before, after) : existingDiff;
    if (changes) {
      for (let index = changes.deleted.length - 1; index >= 0; index--) splice(changes.deleted[index].from, changes.deleted[index].to, 0);
      for (const range of changes.inserted) splice(range.from, range.from, range.to - range.from);
    } else {
      let prefix = 0, suffix = 0;
      while (prefix < Math.min(before.length, after.length) && before[prefix] === after[prefix]) prefix++;
      while (suffix < Math.min(before.length, after.length) - prefix && before[before.length - suffix - 1] === after[after.length - suffix - 1]) suffix++;
      splice(prefix, before.length - suffix, after.length - prefix - suffix);
    }
  };
  const recordReplacement = (oldText: string, newText: string, sequence: number, resumed: boolean) => {
    if (stats.replacementExamples.filter(example => example.resumed === resumed).length >= 3 || oldText === newText) return;
    let start = 0, oldEnd = oldText.length, newEnd = newText.length;
    while (start < oldEnd && start < newEnd && oldText[start] === newText[start]) start++;
    while (oldEnd > start && newEnd > start && oldText[oldEnd - 1] === newText[newEnd - 1]) { oldEnd--; newEnd--; }
    if (start === oldEnd || start === newEnd || Math.max(oldEnd, newEnd) - start > 80) return;
    const word = /[\p{L}\p{M}]/u;
    while (start > 0 && word.test(oldText[start - 1]) && Math.max(oldEnd, newEnd) - start < 80) start--;
    while (oldEnd < oldText.length && word.test(oldText[oldEnd]) && Math.max(oldEnd, newEnd) - start < 80) { oldEnd++; newEnd++; }
    const before = oldText.slice(start, oldEnd), after = newText.slice(start, newEnd);
    if (word.test(before) && word.test(after) && !/[\n\r]/.test(before + after)) {
      stats.replacementExamples.push({ before, after, sequence, resumed });
    }
  };
  const days = new Set<string>();
  let time = 0, previousTyping = false, previousEnd = -1, burst = 0;
  let burstMs = 0, replaySequence = 0, lastEditEnd: number | undefined;
  let documentCharacters = 0;
  let keyboardChecked = false;
  const typingIntervals = new Distribution(), burstLengths = new Distribution(), burstDurations = new Distribution(), pauseDurations = new Distribution();
  const finishBurst = () => {
    if (!burst) return;
    burstLengths.add(burst);
    burstDurations.add(burstMs);
    burst = burstMs = 0;
  };
  const recordReturn = (from: number, end: number, before: Text) => {
    if (lastEditEnd !== undefined) {
      const fromLine = before.lineAt(Math.min(lastEditEnd, before.length)).number, toLine = before.lineAt(from).number;
      if (toLine < fromLine) {
        stats.backwardReturns++;
        if (!stats.largestReturn || fromLine - toLine > stats.largestReturn.fromLine - stats.largestReturn.toLine) {
          stats.largestReturn = { sequence: replaySequence, time, fromLine, toLine };
        }
      }
    }
    lastEditEnd = end;
  };
  let measuredCharacters = 0, mean = 0, squaredDifferences = 0, measuredDelay = 0, measuredAdded = 0;
  let phase: WritingPhase | undefined, followsPause = false;
  const finishPhase = () => {
    if (!phase) return;
    stats.phases.push(phase);
    stats.phases.sort((a, b) => (b.inserted + b.deleted) - (a.inserted + a.deleted) || b.edits - a.edits || a.start - b.start);
    stats.phases.length = Math.min(stats.phases.length, 8);
    phase = undefined;
  };
  const markTime = () => {
    if (!Number.isSafeInteger(time) || !Number.isFinite(new Date(time).getTime())) throw new Error(t('invalidHistoryDate'));
    stats.firstTime = Math.min(stats.firstTime, time);
    stats.lastTime = Math.max(stats.lastTime, time);
  };
  const advanceClock = (delay: number) => {
    time += delay;
    markTime();
    timeline.advance(delay, delay > pauseThresholdMs);
    stats.recordedMs += delay;
  };
  let formattingDelay = 0;
  const tick = (delay: number, typed: number | null, position = -1, insertedUnits = 0) => {
    measuredDelay = measuredAdded = 0;
    advanceClock(delay);
    delay += formattingDelay;
    formattingDelay = 0;
    if (delay > pauseThresholdMs) {
      finishPhase();
      followsPause = true;
      stats.pauses++;
      stats.pauseMs += delay;
      stats.longestPauseMs = Math.max(stats.longestPauseMs, delay);
      pauseDurations.add(delay);
    } else stats.activeMs += delay;
    if (typed !== null) {
      stats.typedCharacters += typed;
      if (previousTyping && delay > 0 && delay <= pauseThresholdMs) {
        stats.typingMs += delay;
        measuredCharacters += typed;
        measuredDelay = delay;
        measuredAdded = typed;
        stats.typingSamples++;
        typingIntervals.add(delay);
        const delta = delay - mean;
        mean += delta / stats.typingSamples;
        squaredDifferences += delta * (delay - mean);
      }
      if (previousTyping && position >= 0 && position === previousEnd && delay <= pauseThresholdMs) { burst += typed; burstMs += delay; }
      else { finishBurst(); stats.bursts++; burst = typed; }
      stats.longestBurstCharacters = Math.max(stats.longestBurstCharacters, burst);
      previousTyping = true;
      previousEnd = position >= 0 ? position + insertedUnits : -1;
    } else { finishBurst(); previousTyping = false; previousEnd = -1; }
  };
  const edited = (kind: WritingPhase['kind'], inserted: number, deleted: number, revision: boolean, endAddition: boolean) => {
    documentCharacters += inserted - deleted;
    timeline.add(time, replaySequence, documentCharacters, measuredAdded, measuredDelay);
    stats.edits++;
    if (revision) { stats.revisions++; if (followsPause) stats.revisionsAfterPause++; }
    if (endAddition) stats.endAdditions++;
    followsPause = false;
    if (phase?.kind !== kind) {
      if (phase?.kind === 'draft' && kind === 'revision') stats.draftToRevision++;
      if (phase?.kind === 'revision' && kind === 'draft') stats.revisionToDraft++;
      finishPhase();
      phase = { kind, start: time, end: time, edits: 0, inserted: 0, deleted: 0, typingMs: 0, measuredCharacters: 0, sequence: replaySequence };
      stats.phaseCount++;
    } else { phase.typingMs += measuredDelay; phase.measuredCharacters += measuredAdded; }
    phase.end = time;
    phase.edits++;
    phase.inserted += inserted;
    phase.deleted += deleted;
    const date = new Date(time);
    days.add(`${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`);
  };
  const countChanges = (changes: Change[]) => {
    let inserted = 0, deleted = 0;
    for (const [, removed, added] of changes) {
      inserted += characters(added);
      deleted += characters(removed);
    }
    stats.insertedCharacters += inserted;
    stats.deletedCharacters += deleted;
    return { inserted, deleted };
  };
  const result = readWritingJournal(source, (row, before, after) => {
    const code = row[0];
    if (code === 2 || code === '@' || code === '=') {
      formattingDelay = 0;
      keyboardChecked = code === '@' ? row[2] === 1 : row[3] === 1;
      finishPhase();
      finishBurst();
      lastEditEnd = undefined;
      followsPause = false;
      if (stats.segments) {
        timeline.advance(Math.max(0, row[1] - time), true);
        if (row[1] < time) stats.clockRegressions++;
        else stats.outsideCaptureMs += row[1] - time;
      }
      stats.segments++;
      time = row[1];
      markTime();
      previousTyping = false;
      previousEnd = -1;
      burst = 0;
      if (code !== '@') {
        const addresses = new AddressMask(after, [{ from: 0, to: after.length }]);
        documentCharacters = characters(row[2]) - addresses.hiddenCharacters;
        if (code === 2) stats.initialCharacters = documentCharacters;
        if (code === '=') {
          stats.importedStates++;
          const prior = before.toString();
          let rawDiff: ReturnType<typeof compareTextChanges> | undefined;
          if (before.length + after.length <= DOOMED_LIMITS.inputUnits) {
            const oldText = new AddressMask(before, [{ from: 0, to: before.length }]).outside(0, prior);
            const newText = addresses.outside(0, row[2]);
            const changes = compareTextChanges(oldText, newText);
            if (oldText === prior && newText === row[2]) rawDiff = changes;
            if (changes) {
              stats.snapshotChanges.compared++;
              for (const { from, to } of changes.inserted) stats.snapshotChanges.inserted += characters(newText.slice(from, to));
              for (const { from, to } of changes.deleted) stats.snapshotChanges.deleted += characters(oldText.slice(from, to));
            }
            recordReplacement(oldText, newText, replaySequence, true);
          }
          if (prior !== row[2]) replaySequence++;
          importSnapshot(prior, row[2], rawDiff);
        }
      }
      if (code !== '=') clipboard = undefined;
      if (code === 2 && origins !== null) origins = row[2].length ? [{ units: row[2].length, kind: 'imported' }] : [];
      timeline.add(time, replaySequence, documentCharacters);
      return;
    }
    if (code === 'c') {
      clipboard = copied(row[2], before, false);
      tick(row[1], null);
      timeline.add(time, replaySequence, documentCharacters);
      const mask = new AddressMask(before, row[2].map(([a, b]) => ({ from: Math.min(a, b), to: Math.max(a, b) })).sort((a, b) => a.from - b.from));
      if (row[2].some(([a, b]) => mask.outside(Math.min(a, b), before.sliceString(Math.min(a, b), Math.max(a, b))).length)) stats.copies++;
      return;
    }
    if (code === '+') {
      followPaste(row[2], 0, row[3].length);
      const { visible, current, contextDelta } = withoutAddresses(before, after, [[row[2], '', row[3]]]);
      attribute(row[2], row[2], row[3].length, keyboardChecked ? 'typing' : 'other', undefined, visible[0][2].length > 0);
      documentCharacters += contextDelta;
      const revision = !atWritingEnd(row[2], before);
      let index = 0, position = row[2], firstVisible = true;
      for (const point of row[3]) {
        replaySequence++;
        const counted = !current.includes(position);
        tick(index === 0 ? row[1] : row[4]![index - 1], counted && keyboardChecked ? 1 : null, position, point.length);
        if (counted) {
          if (!keyboardChecked) stats.legacyTypingEdits++;
          if (firstVisible) recordReturn(row[2], row[2] + row[3].length, before);
          firstVisible = false;
          stats.insertedCharacters++;
          if (revision) stats.interiorEdits++;
          edited(revision ? 'revision' : 'draft', 1, 0, revision, !revision);
        } else timeline.add(time, replaySequence, documentCharacters);
        position += point.length;
        index++;
      }
      return;
    }
    if (pasteRange) {
      const deletion = code !== 'x' && code !== 'm' && row[2].every(([, , added]) => !added);
      for (let i = row[2].length - 1; i >= 0; i--) {
        const [from, removed, added] = row[2][i];
        followPaste(from, removed.length, added.length, deletion);
      }
    }
    const { visible, contextDelta } = withoutAddresses(before, after, row[2]);
    documentCharacters += contextDelta;
    const counted = visible.filter(([, removed, added]) => removed || added);
    const relevant = row[2].filter((_, i) => visible[i][1] || visible[i][2]);
    // Classify the original edit, excluding URL-only splices in a mixed transaction.
    const input = relevant.length ? journalInput([code, row[1], relevant, row[3]], keyboardChecked, before) : undefined;
    if (input === 'lineBreak') {
      for (let i = row[2].length - 1; i >= 0; i--) {
        const [from, removed, added] = row[2][i];
        attribute(from, from + removed.length, added.length, 'other', undefined, false);
        documentCharacters += characters(visible[i][2]) - characters(visible[i][1]);
        if (lastEditEnd !== undefined && lastEditEnd > from) {
          lastEditEnd = Math.max(from, lastEditEnd - removed.length) + added.length;
        }
      }
      advanceClock(row[1]);
      formattingDelay += row[1];
      finishBurst();
      previousTyping = false;
      timeline.add(time, ++replaySequence, documentCharacters);
      return;
    }
    const typing = input === 'typing', external = input === 'external' || input === 'correction';
    const isFormatting = ([pos, removed, added]: Change) => automaticQuote(removed, added) || frenchSpacing(before, pos, removed, added);
    const contentChanges = input === 'typography' ? [] : counted.filter((_, i) => !external || !isFormatting(relevant[i]));
    const { inserted, deleted } = countChanges(counted);
    if (contentChanges.some(([, removed, added]) => removed && added)) stats.replacements++;
    if (relevant.some(change => input !== 'typography' && !(external && isFormatting(change)) && !atWritingEnd(change[0] + change[1].length, before))) stats.interiorEdits++;
    if (code === 'x') clipboard = copied(row[2].map(([position, removed]) => [position, position + removed.length]), before, true);
    const transfer = code === 'p' ? clipboard : code === 'm' ? copied(row[2].filter(([, removed]) => removed.length > 0).map(([position, removed]) => [position, position + removed.length]), before, true) : undefined;
    const insertions = row[2].filter(([, , added]) => added.length > 0);
    const reused = !!transfer?.text && insertions.length === 1 && insertions[0][2] === transfer.text;
    const moved = reused && transfer.cut;
    if (reused && counted.length) {
      if (moved) stats.internalMoves++;
      else stats.internalCopies++;
    }
    const origin: InputOrigin = external ? 'external' : typing ? 'typing' : code === 'p' ? 'paste' : code === 'i' ? 'composition' : code === 'u' || code === 'r' ? 'restored' : 'other';
    for (let index = row[2].length - 1; index >= 0; index--) {
      const [position, removed, added] = row[2][index];
      const countPasteChange = !!(visible[index][1] || visible[index][2]);
      const quote = (external || input === 'typography') && automaticQuote(removed, added);
      if (quote && removed.length === 1) {
        // Keep the original quote's attribution, adding only the guillemet's spacing.
        if (added.length > 1) {
          const space = added.startsWith('«') ? position + 1 : position;
          attribute(space, space, added.length - 1, 'other', undefined, countPasteChange);
        }
        continue;
      }
      const formatting = quote || (input === 'typography' || external) && frenchSpacing(before, position, removed, added);
      const kind = formatting ? 'other' : external && removed && added ? 'externalReplacement' : reused ? 'other' : origin;
      attribute(position, position + removed.length, added.length, kind, reused && added.length > 0 ? transfer.parts : undefined, countPasteChange);
    }
    const singleTyping = typing && counted.length === 1 && inserted > 0;
    const linear = singleTyping && relevant[0][1] === '';
    if (typing && !singleTyping) stats.typedCharacters++;
    if (counted.length && code === 't' && !keyboardChecked) stats.legacyTypingEdits++;
    replaySequence++;
    tick(row[1], singleTyping ? inserted : null, linear ? relevant[0][0] : -1, linear ? relevant[0][2].length : 0);
    if (!counted.length) {
      timeline.add(time, replaySequence, documentCharacters);
      if (code === 'p' && reused && clipboard) clipboard.cut = false;
      return;
    }
    let offset = 0, end = 0;
    for (const [position, removed, added] of row[2]) { end = position + offset + added.length; offset += added.length - removed.length; }
    if (external) lastEditEnd = undefined;
    else recordReturn(row[2][0][0], end, before);
    const revision = input !== 'typography' && !external && (deleted > 0 || relevant.some(([position]) => !atWritingEnd(position, before)));
    const endAddition = !external && inserted > 0 && deleted === 0 && relevant.every(([position]) => atWritingEnd(position, before));
    edited(external ? 'external' : reused ? moved ? 'move' : 'reuse' : code === 'p' ? 'paste' : revision ? 'revision' : endAddition ? 'draft' : 'other', inserted, deleted, revision, endAddition);
    if (code === 'p' && inserted > 0) { stats.pastes++; stats.pastedCharacters += inserted; stats.largestPasteCharacters = Math.max(stats.largestPasteCharacters, inserted); }
    let pasteOffset = 0;
    if (code === 'p' && !reused) for (const [i, [position, removed, added]] of row[2].entries()) {
      const from = position + pasteOffset;
      pasteOffset += added.length - removed.length;
      const count = characters(visible[i][2]);
      if (!count) continue;
      if (count > stats.largestUnattributedInsertion) {
        stats.largestUnattributedInsertion = count;
        stats.largestPasteSequence = replaySequence;
        stats.largestPasteDeleted = false;
        pasteRange = count >= SHORT_FRAGMENT_LIMIT ? { from, to: from + added.length } : undefined;
      }
      if (count < SHORT_FRAGMENT_LIMIT) stats.shortInsertions++;
      else stats.largeInsertions++;
    }
    if (code === 'p' && reused && clipboard) clipboard.cut = false;
    if (code === 'x') stats.cuts++;
    if (code === 'u') stats.undo++;
    if (code === 'r') stats.redo++;
    if (code === 'i') stats.compositions++;
    if (external) {
      if (code === 'e' && row[3] === 'insertReplacementText') stats.replacementInputs++;
      stats.externalEdits++;
      let addedCount = 0, removedCount = 0;
      for (const [, removed, added] of contentChanges) {
        addedCount += characters(added);
        removedCount += characters(removed);
      }
      stats.externalInserted += addedCount;
      stats.externalDeleted += removedCount;
      if (input === 'correction') {
        stats.corrections.count++;
        stats.corrections.inserted += addedCount;
        stats.corrections.deleted += removedCount;
        if (row[3] === 'input.toolbox-correction') {
          stats.toolboxCorrections.count++;
          stats.toolboxCorrections.inserted += addedCount;
          stats.toolboxCorrections.deleted += removedCount;
        }
        stats.corrections.firstSequence ??= replaySequence;
      } else {
        if (row[3] === 'external.unfocused') {
          stats.unfocusedEdits++;
          stats.firstUnfocusedSequence ??= replaySequence;
        }
        for (const [, removed, added] of contentChanges) {
          if (removed && added) recordReplacement(removed, added, replaySequence - 1, false);
        }
      }
      stats.firstExternalSequence ??= replaySequence;
    } else if (code === 'e' && input !== 'typography') stats.unknownEdits++;
  });
  finishPhase();
  finishBurst();
  stats.typingIntervals = typingIntervals.summary();
  stats.burstLengths = burstLengths.summary();
  stats.burstDurations = burstDurations.summary();
  stats.pauseDurations = pauseDurations.summary();
  stats.phases.sort((a, b) => a.start - b.start);
  const finalDocument = Text.of(result.text.split('\n'));
  const finalMask = new AddressMask(finalDocument, [{ from: 0, to: finalDocument.length }]);
  stats.finalCharacters = characters(result.text) - finalMask.hiddenCharacters;
  if (origins !== null) {
    const counts: Record<InputOrigin, number> = { typing: 0, paste: 0, imported: 0, composition: 0, restored: 0, external: 0, other: 0 };
    const parts = origins;
    let index = 0, position = 0, end = parts[0]?.units ?? 0;
    stats.remainingExternalReplacements = 0;
    for (const point of result.text) {
      while (position >= end && index < parts.length - 1) end += parts[++index].units;
      const kind = position + point.length <= end ? parts[index].kind : 'other';
      const counted = !finalMask.includes(position);
      position += point.length;
      if (!counted) continue;
      if (kind === 'externalReplacement') {
        stats.remainingExternalReplacements++;
        counts.external++;
      } else counts[kind]++;
    }
    stats.remainingOrigins = counts;
  }
  stats.incompleteTail = result.incompleteTail;
  stats.days = days.size;
  stats.calendarMs = stats.lastTime - stats.firstTime;
  if (stats.typingMs > 0) {
    stats.charactersPerMinute = measuredCharacters * 60000 / stats.typingMs;
    stats.conventionalWordsPerMinute = stats.charactersPerMinute / 5;
  }
  if (stats.typingSamples > 0) stats.intervalMeanMs = mean;
  if (stats.typingSamples > 1) {
    stats.intervalDeviationMs = Math.sqrt(squaredDifferences / stats.typingSamples);
    stats.intervalVariation = stats.intervalDeviationMs / mean;
  }
  const knownAdditions = stats.typedCharacters + stats.pastedCharacters;
  if (knownAdditions > 0) stats.pasteShare = stats.pastedCharacters / knownAdditions;
  return stats;
}

export function interpretWriting(stats: WritingAnalysis) {
  const findings: { kind: MessageKey; text: string; sequence?: number }[] = [];
  const numbers = new Intl.NumberFormat(getLocale());
  const percentages = new Intl.NumberFormat(getLocale(), { style: 'percent', maximumFractionDigits: 1 });
  const add = (kind: MessageKey, values: Record<string, string>, sequence?: number) => {
    findings.push({ kind, text: t(kind, values), sequence });
  };
  const pasteFinding = stats.largestPasteDeleted ? 'findingLargeInsertionDeleted' : 'findingLargeInsertionText';
  const pasteSize = { largest: numbers.format(stats.largestUnattributedInsertion) };
  const remaining = stats.remainingOrigins;
  if (remaining && stats.finalCharacters) {
    const typed = remaining.typing + remaining.composition;
    const uncertain = remaining.imported + remaining.restored + remaining.external + remaining.other;
    const values = { typed: percentages.format(typed / stats.finalCharacters), pasted: percentages.format(remaining.paste / stats.finalCharacters),
      uncertain: percentages.format(uncertain / stats.finalCharacters), limit: numbers.format(SHORT_FRAGMENT_LIMIT),
      passage: t(pasteFinding, pasteSize) };
    if (typed > stats.finalCharacters / 2) add('findingTypedText', values);
    else if (remaining.paste > stats.finalCharacters / 2) add(stats.largeInsertions ? 'findingPastedText' : 'findingShortInsertionsText', values,
      stats.largeInsertions ? stats.largestPasteSequence - 1 : undefined);
    else if (uncertain > stats.finalCharacters / 2) add('findingUncertainText', values);
    else add('findingMixedText', values);
  }
  if (stats.largeInsertions && (!remaining || remaining.paste <= stats.finalCharacters / 2)) {
    add(pasteFinding, pasteSize, stats.largestPasteSequence - 1);
  }
  if (!stats.finalCharacters) return findings;
  if (stats.internalMoves || stats.internalCopies) {
    const occurrences = (count: number) => t(count === 1 ? 'occurrenceOnce' : 'occurrenceMany', { count: numbers.format(count) });
    const key = !stats.internalMoves ? 'findingCopiesText' : !stats.internalCopies ? 'findingMovesText' : 'findingInternalReuseText';
    add(key, { moves: occurrences(stats.internalMoves), copies: occurrences(stats.internalCopies) });
  }
  if (stats.largestReturn) add('findingReturnsText', { from: numbers.format(stats.largestReturn.fromLine),
    to: numbers.format(stats.largestReturn.toLine) }, stats.largestReturn.sequence);
  if (stats.initialCharacters) add('findingInitialText', { initial: t(stats.initialCharacters === 1 ? 'characterCountOne' : 'characterCountOther', { count: numbers.format(stats.initialCharacters) }) });
  return findings;
}
