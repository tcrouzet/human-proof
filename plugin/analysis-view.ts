import { addPanelClose } from './panel-close';
import { t, getLocale } from './i18n';
import { ItemView, Notice, setIcon, type ViewStateResult, type WorkspaceLeaf } from 'obsidian';
import { interpretWriting, SHORT_FRAGMENT_LIMIT, type WritingAnalysis } from './analysis';
import type { CheckedRecording, RecordingExport } from './recording-export';
import { bitcoinExplorer } from './bitcoin-proof';
import { showTimeline } from './timeline-view';
import { timelineRates, typingSpeedBand } from './timeline';
import source from './analysis-worker.ts?worker';

import proofSource from './export-worker.ts?worker';

export const analysisViewType = 'human-proof-analysis';

export class AnalysisView extends ItemView {
  private worker?: Worker;
  private url?: string;
  private proofWorker?: Worker;
  private proofUrl?: string;
  private generation = 0;
  private path = '';
  private report!: HTMLElement;

  constructor(leaf: WorkspaceLeaf, private readonly read: (path: string) => Promise<string | null>, private readonly pauseThreshold: () => number,
    private readonly review: (path: string, sequence: number) => Promise<void>,
    private readonly imported: (path: string) => { file: File; recording?: CheckedRecording } | undefined,
    private readonly localExport: (path: string) => Promise<RecordingExport>) {
    super(leaf);
    addPanelClose(this, t('closeAnalysis'));
  }

  getViewType(): string { return analysisViewType; }
  getDisplayText(): string {
    const imported = this.imported(this.path);
    return this.path ? t('analysisTitle', { path: imported?.recording?.note ?? imported?.file.name ?? this.path }) : t('analysis');
  }
  getIcon(): string { return 'human-proof'; }
  getState(): Record<string, unknown> { return { path: this.path }; }

  async onOpen(): Promise<void> {
    this.contentEl.addClass('human-proof-analysis');
  }

  async setState(state: { path?: unknown }, result: ViewStateResult): Promise<void> {
    const generation = ++this.generation;
    this.stop();
    this.path = typeof state.path === 'string' ? state.path : '';
    this.contentEl.empty();
    this.stopProof();
    const section = this.contentEl.createEl('section');
    this.report = this.contentEl.createDiv();
    this.contentEl.scrollTop = 0;
    void this.checkProof(section, generation);
    await super.setState(state, result);
  }

  private async checkProof(section: HTMLElement, generation: number): Promise<void> {
    const title = section.createEl('h2', { cls: 'human-proof-integrity-title', text: t('exportValidationTitle') });
    const symbol = title.createSpan({ attr: { 'aria-hidden': 'true' } });
    const details = section.createDiv({ attr: { 'aria-live': 'polite' } });
    const imported = this.imported(this.path);
    const show = (recording: CheckedRecording) => {
      if (imported) imported.recording = recording;
      const complete = recording.proofs.length > 0 && recording.verifiedEvents === recording.events;
      setIcon(symbol, complete ? 'circle-check' : 'circle-minus');
      symbol.addClass(complete ? 'is-verified' : 'is-unconfirmed');
      this.showValidation(details, recording);
      if (imported) this.loadAnalysis(generation, recording.journal);
    };
    if (imported?.recording) { show(imported.recording); return; }
    details.setText(t('proofChecking'));
    const fail = (message: string) => {
      if (generation !== this.generation) return;
      this.stopProof();
      setIcon(symbol, 'circle-x');
      symbol.addClass('is-failed');
      details.setText(t('exportValidationFailed', { message }));
    };
    try {
      const file = imported?.file ?? await this.localExport(this.path);
      if (generation !== this.generation) return;
      if ('journal' in file) this.loadAnalysis(generation, file.journal);
      this.proofUrl = URL.createObjectURL(new Blob([proofSource], { type: 'text/javascript' }));
      const worker = this.proofWorker = new Worker(this.proofUrl);
      worker.onerror = event => { event.preventDefault(); fail(event.message || t('invalidRecordingExport')); };
      worker.onmessageerror = () => fail(t('invalidRecordingExport'));
      worker.onmessage = ({ data }: MessageEvent<{ result: CheckedRecording } | { error: string }>) => {
        if (worker !== this.proofWorker) return;
        this.stopProof();
        if ('error' in data) fail(data.error);
        else show(data.result);
      };
      worker.postMessage({ file, locale: getLocale() });
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error));
      if (!imported && generation === this.generation && !this.worker) {
        try {
          const history = await this.read(this.path);
          if (history !== null && generation === this.generation) this.loadAnalysis(generation, history);
        } catch { /* The proof section already displays the read failure. */ }
      }
    }
  }

  private showValidation(section: HTMLElement, recording: CheckedRecording): void {
    section.empty();
    if (!recording.proofs.length) {
      section.createEl('p', { text: t('exportNoCheckpoints') });
      return;
    }
    const list = section.createEl('ol');
    const dates = new Intl.DateTimeFormat(getLocale(), { dateStyle: 'short', timeStyle: 'short' });
    let start: string | undefined;
    for (const proof of recording.proofs) {
      const row = list.createEl('li');
      const date = dates.format(new Date(proof.createdAt));
      const period = row.createDiv();
      if (proof.status === 'verified') {
        const label = t('checkpointStateVerified');
        const mark = period.createSpan({ cls: 'human-proof-checkpoint-check', attr: { role: 'img', 'aria-label': label, title: label } });
        setIcon(mark, 'check');
      }
      period.appendText(start === undefined ? t('checkpointFirstPeriodSummary', { date }) : t('checkpointPeriodSummary', { start, date }));
      start = date;
      if (proof.block) {
        const { height, time, hash } = proof.block;
        row.createEl('a', { text: t('checkpointBitcoinBlock', { height: height.toLocaleString(getLocale()) }),
          href: bitcoinExplorer + '/block/' + hash, attr: { target: '_blank', rel: 'noopener noreferrer' } });
        row.appendText(' — ' + t('checkpointAttestedDate', { date: new Date(time * 1000).toLocaleString(getLocale()) }));
      } else row.appendText(t(proof.status === 'pending' ? 'proofBlockPending' : 'checkpointStateError'));
    }
    if (recording.proofs[recording.proofs.length - 1].events < recording.events) {
      section.createEl('p', { text: t('changesAfterCheckpoint') });
    }
  }

  private loadAnalysis(generation: number, history: string): void {
    this.report.setText(t('calculatingAnalysis'));
    try {
      this.url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
      this.worker = new Worker(this.url);
      this.worker.onmessage = (event: MessageEvent<{ stats: WritingAnalysis } | { error: string }>) => {
        if (generation !== this.generation) return;
        this.stop();
        try {
          if ('error' in event.data) this.report.setText(event.data.error);
          else this.showAnalysis(event.data.stats);
        } catch (error) {
          this.report.setText(error instanceof Error ? error.message : String(error));
        }
      };
      this.worker.onerror = event => { event.preventDefault(); if (generation !== this.generation) return; this.stop(); this.report.setText(t('analysisFailed')); };
      this.worker.onmessageerror = () => { if (generation !== this.generation) return; this.stop(); this.report.setText(t('analysisUnreadable')); };
      this.worker.postMessage({ source: history, pauseThresholdMs: this.pauseThreshold() * 1000, locale: getLocale() });
    } catch (error) {
      if (generation !== this.generation) return;
      this.stop();
      this.report.setText(error instanceof Error ? error.message : String(error));
    }
  }

  private showAnalysis(stats: WritingAnalysis): void {
    const number = (value: number | null, suffix = '') => value === null ? t('notMeasurable') : value.toLocaleString(getLocale(), { maximumFractionDigits: 1 }) + suffix;
    const quantity = (value: number | null, unit: 'characterCount' | 'typingRate') => {
      if (value === null) return t('notMeasurable');
      const form = new Intl.PluralRules(getLocale(), { maximumFractionDigits: 1 }).select(value) === 'one' ? 'One' : 'Other';
      return t(`${unit}${form}`, { count: number(value) });
    };
    const percent = (value: number | null) => value === null ? t('notMeasurable') : new Intl.NumberFormat(getLocale(), { style: 'percent', maximumFractionDigits: 1 }).format(value);
    const duration = (value: number) => {
      if (value > 0 && value < 1000) return number(value, ' ms');
      const seconds = Math.round(value / 1000), hours = Math.floor(seconds / 3600), minutes = Math.floor(seconds % 3600 / 60);
      const unit = (value: number, unit: string) => new Intl.NumberFormat(getLocale(), { style: 'unit', unit, unitDisplay: 'short' }).format(value);
      return [hours ? unit(hours, 'hour') : '', minutes || hours ? unit(minutes, 'minute') : '', unit(seconds % 60, 'second')].filter(Boolean).join(' ');
    };
    const path = this.path;
    const review = (sequence: number) => { void this.review(path, sequence).catch(error => new Notice(String(error))); };
    const replayButton = (parent: HTMLElement, sequence: number) => {
      parent.createEl('button', { text: t('reviewInReplay'), attr: { type: 'button' } }).addEventListener('click', () => review(sequence));
    };
    this.report.empty();
    this.report.createEl('h2', { text: t('writingAnalysisTitle') });
    const date = new Intl.DateTimeFormat(getLocale(), { dateStyle: 'medium', timeStyle: 'medium' });
    const speedData = timelineRates(stats.timeline);
    const range = t('dateRange', {
      start: date.format(stats.timeline[0].first.time), initial: quantity(stats.initialCharacters, 'characterCount'),
      end: date.format(stats.timeline[stats.timeline.length - 1].last.time), final: quantity(stats.finalCharacters, 'characterCount')
    });
    const median = speedData.median;
    const band = median === null ? undefined : typingSpeedBand(median);
    const writingSummary = this.report.createEl('p', { text: median === null || !band ? range : t('writingRangeWithSpeed', {
      range, speed: median.toLocaleString(getLocale(), { maximumFractionDigits: 0 }), level: t(band.level).toLocaleLowerCase(getLocale())
    }) });
    if (!stats.finalCharacters) this.report.createEl('p', { text: t('externalShareEmpty') });
    else if (stats.remainingExternalReplacements !== null || !stats.externalEdits) {
      const replaced = stats.remainingExternalReplacements ?? 0;
      this.report.createEl('p', { text: t('externalReplacementShare', {
        share: new Intl.NumberFormat(getLocale(), { style: 'percent', maximumSignificantDigits: 3 }).format(replaced / stats.finalCharacters),
        count: number(replaced), total: number(stats.finalCharacters)
      }) });
    }
    this.report.createEl('button', { text: t('replayWriting'), attr: { type: 'button' } }).onclick = () => review(0);
    const corrections = stats.corrections;
    if (corrections.firstSequence !== null) {
      const sequence = corrections.firstSequence;
      this.report.createEl('h3', { text: t('findingExternalTitle') });
      const toolbox = stats.toolboxCorrections;
      if (corrections.count > toolbox.count) this.report.createEl('p', { text: t('findingExternalText', {
        count: number(corrections.count), inserted: number(corrections.inserted), deleted: number(corrections.deleted)
      }) });
      if (toolbox.count) this.report.createEl('p', { text: t('toolboxCorrectionSource', {
        count: number(toolbox.count), total: quantity(toolbox.inserted + toolbox.deleted, 'characterCount'),
        inserted: number(toolbox.inserted), deleted: number(toolbox.deleted)
      }) });
      this.report.createEl('button', { text: t('replayFirstExternal'), attr: { type: 'button' } }).onclick = () => review(sequence - 1);
    }
    if (stats.firstUnfocusedSequence !== null) {
      const row = this.report.createEl('p', { text: t('unfocusedEdits', { count: number(stats.unfocusedEdits) }) + ' ' });
      replayButton(row, stats.firstUnfocusedSequence - 1);
    }
    const examples = stats.replacementExamples.filter(example => !example.resumed);
    if (examples.length) {
      this.report.createEl('h3', { text: t('unlabelledReplacements') });
      const list = this.report.createEl('ul');
      for (const example of examples) {
        const row = list.createEl('li', { text: t('replacementExample', { before: example.before, after: example.after }) + ' ' });
        replayButton(row, example.sequence);
      }
    }
    if (stats.legacyTypingEdits) this.report.createEl('p', { text: t('legacyTypingNote') });
    const timeline = showTimeline(this.report, stats.timeline, speedData, duration, review);
    const findings = interpretWriting(stats);
    if (findings.length) {
      this.report.createEl('h3', { text: t('processReading') });
      const list = this.report.createEl('ul');
      for (const finding of findings) {
        const entry = list.createEl('li', { text: finding.text });
        if (finding.sequence !== undefined) {
          entry.appendText(' ');
          replayButton(entry, finding.sequence);
        }
      }
    }
    const details = this.report.createEl('section');
    const notes: { label: HTMLElement; text: string }[] = [];
    const group = (title: string, rows: [string, string, string?][]) => {
      details.createEl('h3', { text: title });
      const body = details.createEl('table').createEl('tbody');
      for (const [name, value, explanation] of rows) {
        const row = body.createEl('tr');
        const label = row.createEl('th', { text: name, attr: { scope: 'row' } });
        if (explanation) {
          notes.push({ label, text: t('footnoteText', { term: name, explanation }) });
        }
        row.createEl('td', { text: value });
      }
    };
    if (stats.remainingOrigins) group(t('remainingOrigins'), [
      [t('originTyping'), quantity(stats.remainingOrigins.typing, 'characterCount')],
      [t('originComposition'), quantity(stats.remainingOrigins.composition, 'characterCount')],
      [t('originPaste'), quantity(stats.remainingOrigins.paste, 'characterCount')],
      [t('originImported'), quantity(stats.remainingOrigins.imported, 'characterCount'), t('originTrackingNote')],
      [t('originRestored'), quantity(stats.remainingOrigins.restored, 'characterCount')],
      [t('originExternal'), quantity(stats.remainingOrigins.external, 'characterCount')],
      [t('originOther'), quantity(stats.remainingOrigins.other, 'characterCount')]
    ]);
    if (stats.phases.length) details.createEl('h3', { text: t('mainSequences') });
    const sequences = details.createEl('ol');
    for (const phase of stats.phases) {
      const entry = sequences.createEl('li');
      entry.createEl('strong', { text: t('phaseLabel', { date: new Date(phase.start).toLocaleString(getLocale()), kind: t(phase.kind) }) });
      const summary = entry.createEl('p', { text: t('phaseSummary', {
        added: number(phase.inserted), removed: number(phase.deleted), duration: duration(phase.end - phase.start)
      }) });
      if (phase.typingMs > 0) {
        const rate = quantity(phase.measuredCharacters * 60000 / phase.typingMs, 'typingRate');
        summary.appendText(' · ' + t('phaseSpeed', { rate }));
      }
      replayButton(entry, phase.sequence);
    }
    group(t('timeGroup'), [
      [t('calendarTime'), duration(stats.calendarMs), t('calendarTimeNote')], [t('recordedTime'), duration(stats.recordedMs)],
      [t('activeTime'), duration(stats.activeMs), t('activeTimeNote')], [t('typingTime'), duration(stats.typingMs), t('typingTimeNote')],
      [t('longPauses'), number(stats.pauses)], [t('pauseTime'), duration(stats.pauseMs)],
      [t('medianPause'), stats.pauseDurations ? duration(stats.pauseDurations.median) : t('notMeasurable')],
      [t('longestPause'), duration(stats.longestPauseMs)], [t('uncapturedTime'), duration(stats.outsideCaptureMs), t('uncapturedTimeNote')],
      [t('captureSequences'), number(stats.segments), t('captureSequencesNote')], [t('writingDays'), number(stats.days)]
    ]);
    group(t('cadenceGroup'), [
      [t('typingSpeed'), quantity(stats.charactersPerMinute, 'typingRate')],
      [t('typingSamples'), number(stats.typingSamples)], [t('meanInterval'), number(stats.intervalMeanMs, ' ms')],
      [t('intervalDeviation'), number(stats.intervalDeviationMs, ' ms'), t('intervalDeviationNote')],
      [t('cadenceVariation'), percent(stats.intervalVariation), t('cadenceVariationNote')],
      [t('medianInterval'), number(stats.typingIntervals?.median ?? null, ' ms'), t('medianIntervalNote')],
      [t('intervalQuartiles'), stats.typingIntervals ? t('range', { low: number(stats.typingIntervals.p25, ' ms'), high: number(stats.typingIntervals.p75, ' ms') }) : t('notMeasurable'), t('intervalQuartilesNote')],
      [t('intervalPercentiles'), stats.typingIntervals ? t('range', { low: number(stats.typingIntervals.p10, ' ms'), high: number(stats.typingIntervals.p90, ' ms') }) : t('notMeasurable'), t('intervalPercentilesNote')],
      [t('intervalIqr'), number(stats.typingIntervals?.iqr ?? null, ' ms'), t('intervalIqrNote')],
      [t('intervalMad'), number(stats.typingIntervals?.mad ?? null, ' ms'), t('intervalMadNote')],
      [t('typingBursts'), number(stats.bursts), t('typingBurstsNote')], [t('longestBurst'), quantity(stats.longestBurstCharacters, 'characterCount')],
      [t('medianBurstLength'), quantity(stats.burstLengths?.median ?? null, 'characterCount')],
      [t('medianBurstDuration'), stats.burstDurations ? duration(stats.burstDurations.median) : t('notMeasurable'), t('burstDurationNote')]
    ]);
    group(t('revisionsGroup'), [
      [t('initialText'), quantity(stats.initialCharacters, 'characterCount')], [t('finalText'), quantity(stats.finalCharacters, 'characterCount')],
      [t('addedCharacters'), number(stats.insertedCharacters), t('addedCharactersNote')], [t('deletedCharacters'), number(stats.deletedCharacters)],
      [t('typedCharacters'), number(stats.typedCharacters)], [t('observedEdits'), number(stats.edits)],
      [t('replacements'), number(stats.replacements)], [t('interiorEdits'), number(stats.interiorEdits), t('interiorEditsNote')],
      [t('draftToRevision'), number(stats.draftToRevision), t('phaseTransitionsNote')],
      [t('revisionToDraft'), number(stats.revisionToDraft)],
      [t('backwardReturns'), number(stats.backwardReturns), t('backwardReturnsNote')],
      [t('undoRedo'), number(stats.undo) + ' / ' + number(stats.redo)]
    ]);
    group(t('pastesGroup'), [
      [t('internalMoves'), number(stats.internalMoves)], [t('internalCopies'), number(stats.internalCopies)],
      [t('shortInsertions'), number(stats.shortInsertions), t('insertionSizeNote', { limit: number(SHORT_FRAGMENT_LIMIT) })],
      [t('largeInsertions'), number(stats.largeInsertions)],
      [t('pastes'), number(stats.pastes), t('pasteAnnotationNote')], [t('pastedCharacters'), number(stats.pastedCharacters)],
      [t('largestPaste'), quantity(stats.largestPasteCharacters, 'characterCount')],
      [t('pasteShare'), percent(stats.pasteShare), t('pasteShareNote')],
      [t('pastedTextChanged'), stats.pastedTextChanged === null ? t('notMeasurable') : stats.pastedTextChanged ? t('yes') : t('no')],
      [t('cutCopy'), number(stats.cuts) + ' / ' + number(stats.copies)], [t('ime'), number(stats.compositions), t('imeNote')],
      [t('findingExternalTitle'), number(corrections.count)],
      [t('externalEdits'), number(stats.externalEdits - corrections.count)],
      [t('unknownEdits'), number(stats.unknownEdits), t('unknownEditsNote')], [t('importedStates'), number(stats.importedStates), t('importedStatesNote')]
    ]);
    details.createEl('p', { text: t('analysisTimingHelp', { threshold: number(stats.pauseThresholdMs / 1000) }) });
    details.createEl('p', { text: t('analysisLimits') });
    if (stats.incompleteTail) this.report.createEl('p', { text: t('incompleteAnalysis') });
    if (stats.clockRegressions) this.report.createEl('p', { text: t('clockWarning') });
    details.createEl('h3', { text: t('footnotes') });
    const footnotes = details.createEl('ol', { cls: 'human-proof-footnotes' });
    const notePrefix = 'human-proof-note-' + crypto.randomUUID();
    const jump = (event: MouseEvent, target: HTMLElement) => {
      event.preventDefault();
      event.stopPropagation();
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: 'center' });
    };
    const addFootnote = (label: HTMLElement, text: string, extraLabel?: HTMLElement) => {
      const number = footnotes.childElementCount + 1;
      const id = notePrefix + '-' + number;
      const marker = '[' + number + ']';
      const note = footnotes.createEl('li');
      const back = note.createEl('a', { text: marker + ' ' + text + ' ↩', href: '#' + id + '-ref',
        attr: { id, role: 'doc-backlink', title: t('backToFootnoteReference') } });
      let origin: HTMLAnchorElement;
      const linkReference = (parent: HTMLElement, refId: string) => {
        const labelText = parent === label ? parent.getText() : '';
        if (parent === label) parent.empty();
        const ref = parent.createEl('a', { text: labelText, href: '#' + id, attr: { id: refId, role: 'doc-noteref' } });
        ref.createEl('sup', { text: ' ' + marker });
        ref.addEventListener('click', event => {
          origin = ref;
          back.setAttribute('href', '#' + refId);
          jump(event, back);
        });
        return ref;
      };
      origin = linkReference(label, id + '-ref');
      if (extraLabel) linkReference(extraLabel, id + '-summary');
      back.addEventListener('click', event => jump(event, origin));
      return note;
    };
    for (const { label, text } of notes) addFootnote(label, text);
    if (timeline?.typingLevelLabel && band) {
      const key = band.min === 0 ? 'typingLevelBelowNote' : band.max === undefined ? 'typingLevelAboveNote' : 'typingLevelNote';
      const benchmark = t(key, {
        level: t(band.level), min: number(band.min), max: number(band.max ?? null)
      });
      const note = addFootnote(timeline.typingLevelLabel, t('typingLevelExplanation', { benchmark }), writingSummary);
      const sources = note.createDiv();
      sources.createEl('a', { text: t('typingScaleSource'),
        href: getLocale() === 'fr' ? 'https://thetypingcat.com/fr/test-de-frappe/1m' : 'https://thetypingcat.com/typing-speed-test/1m',
        attr: { target: '_blank', rel: 'noopener noreferrer' } });
      sources.appendText(' · ');
      sources.createEl('a', { text: t('typingStudySource'), href: 'https://doi.org/10.1145/3173574.3174220',
        attr: { target: '_blank', rel: 'noopener noreferrer' } });
    }
    if (timeline) addFootnote(timeline.helpLabel, t('timelineHelp'));
  }

  private stopProof(): void {
    this.proofWorker?.terminate();
    this.proofWorker = undefined;
    if (this.proofUrl) URL.revokeObjectURL(this.proofUrl);
    this.proofUrl = undefined;
  }

  private stop(): void {
    this.worker?.terminate();
    this.worker = undefined;
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = undefined;
  }

  async onClose(): Promise<void> {
    this.generation++;
    this.stopProof();
    this.stop();
    this.contentEl.empty();
  }
}
