import { t, getLocale } from './i18n';
import { ItemView, Notice, type ViewStateResult, type WorkspaceLeaf } from 'obsidian';
import { interpretWriting, SHORT_FRAGMENT_LIMIT, type WritingAnalysis } from './analysis';
import { showTimeline } from './timeline-view';
import source from './analysis-worker.ts?worker';

export const analysisViewType = 'human-proof-analysis';

export class AnalysisView extends ItemView {
  private worker?: Worker;
  private url?: string;
  private generation = 0;
  private path = '';

  constructor(leaf: WorkspaceLeaf, private readonly read: (path: string) => Promise<string | null>, private readonly pauseThreshold: () => number,
    private readonly review: (path: string, sequence: number) => Promise<void>) {
    super(leaf);
    this.addAction('x', t('closeAnalysis'), () => this.leaf.detach());
  }

  getViewType(): string { return analysisViewType; }
  getDisplayText(): string { return this.path ? t('analysisTitle', { path: this.path }) : t('analysis'); }
  getIcon(): string { return 'human-proof'; }
  getState(): Record<string, unknown> { return { path: this.path }; }

  async onOpen(): Promise<void> {
    this.contentEl.addClass('human-proof-analysis');
  }

  async setState(state: { path?: unknown }, result: ViewStateResult): Promise<void> {
    const generation = ++this.generation;
    this.stop();
    this.path = typeof state.path === 'string' ? state.path : '';
    this.contentEl.setText(t('calculatingAnalysis'));
    await this.loadAnalysis(generation);
    if (generation === this.generation) await super.setState(state, result);
  }

  private async loadAnalysis(generation: number): Promise<void> {
    try {
      const history = this.path ? await this.read(this.path) : null;
      if (generation !== this.generation) return;
      if (history === null) throw new Error(t('noHistory'));
      this.url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
      this.worker = new Worker(this.url);
      this.worker.onmessage = (event: MessageEvent<{ stats: WritingAnalysis } | { error: string }>) => {
        if (generation !== this.generation) return;
        this.stop();
        try {
          if ('error' in event.data) this.contentEl.setText(event.data.error);
          else this.showAnalysis(event.data.stats);
        } catch (error) {
          this.contentEl.setText(error instanceof Error ? error.message : String(error));
        }
      };
      this.worker.onerror = event => { event.preventDefault(); if (generation !== this.generation) return; this.stop(); this.contentEl.setText(t('analysisFailed')); };
      this.worker.onmessageerror = () => { if (generation !== this.generation) return; this.stop(); this.contentEl.setText(t('analysisUnreadable')); };
      this.worker.postMessage({ source: history, pauseThresholdMs: this.pauseThreshold() * 1000, locale: getLocale() });
    } catch (error) {
      if (generation !== this.generation) return;
      this.stop();
      this.contentEl.setText(error instanceof Error ? error.message : String(error));
    }
  }

  private showAnalysis(stats: WritingAnalysis): void {
    const number = (value: number | null, suffix = '') => value === null ? t('notMeasurable') : value.toLocaleString(getLocale(), { maximumFractionDigits: 1 }) + suffix;
    const quantity = (value: number | null, unit: 'characterCount' | 'typingRate' | 'wordRate') => {
      if (value === null) return t('notMeasurable');
      const form = new Intl.PluralRules(getLocale(), { maximumFractionDigits: 1 }).select(value) === 'one' ? 'One' : 'Other';
      return t(`${unit}${form}`, { count: number(value) });
    };
    const percent = (value: number | null) => value === null ? t('notMeasurable') : new Intl.NumberFormat(getLocale(), { style: 'percent', maximumFractionDigits: 1 }).format(value);
    const duration = (value: number) => {
      if (value < 1000) return number(value, ' ms');
      const seconds = Math.round(value / 1000), hours = Math.floor(seconds / 3600), minutes = Math.floor(seconds % 3600 / 60);
      const unit = (value: number, unit: string) => new Intl.NumberFormat(getLocale(), { style: 'unit', unit, unitDisplay: 'short' }).format(value);
      return [hours ? unit(hours, 'hour') : '', minutes || hours ? unit(minutes, 'minute') : '', unit(seconds % 60, 'second')].filter(Boolean).join(' ');
    };
    const path = this.path;
    const review = (sequence: number) => { void this.review(path, sequence).catch(error => new Notice(String(error))); };
    const replayButton = (parent: HTMLElement, sequence: number) => {
      parent.createEl('button', { text: t('reviewInReplay'), attr: { type: 'button' } }).addEventListener('click', () => review(sequence));
    };
    this.contentEl.empty();
    this.contentEl.createEl('p', { text: t('dateRange', { start: new Date(stats.firstTime).toLocaleString(getLocale()), end: new Date(stats.lastTime).toLocaleString(getLocale()) }) });
    this.contentEl.createEl('p', { text: t('interpretationScope') });
    if (stats.legacyTypingEdits) this.contentEl.createEl('p', { text: t('legacyTypingNote') });
    showTimeline(this.contentEl, stats.timeline, duration, review);
    this.contentEl.createEl('h3', { text: t('processReading') });
    const findings = this.contentEl.createEl('ul');
    for (const finding of interpretWriting(stats)) {
      const entry = findings.createEl('li');
      entry.createEl('strong', { text: finding.title });
      entry.createEl('p', { text: finding.text });
      if (finding.sequence !== undefined) replayButton(entry, finding.sequence);
    }
    const details = this.contentEl.createEl('details');
    details.createEl('summary', { text: t('analysisDetails') });
    const notes: string[] = [];
    const group = (title: string, rows: [string, string, string?][]) => {
      details.createEl('h3', { text: title });
      const body = details.createEl('table').createEl('tbody');
      for (const [name, value, explanation] of rows) {
        const row = body.createEl('tr');
        const label = row.createEl('th', { text: name, attr: { scope: 'row' } });
        if (explanation) {
          notes.push(t('footnoteText', { term: name, explanation }));
          label.createEl('sup', { text: ' [' + notes.length + ']' });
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
    details.createEl('p', { text: t('phaseHelp', { shown: number(stats.phases.length), total: number(stats.phaseCount) }) });
    details.createEl('h3', { text: t('mainSequences') });
    const sequences = details.createEl('ol');
    for (const phase of stats.phases) {
      const entry = sequences.createEl('li');
      entry.createEl('strong', { text: t('phaseLabel', { date: new Date(phase.start).toLocaleString(getLocale()), kind: t(phase.kind) }) });
      entry.createEl('p', { text: t('phaseSummary', { edits: number(phase.edits), added: number(phase.inserted), removed: number(phase.deleted), duration: duration(phase.end - phase.start),
        rate: quantity(phase.typingMs > 0 ? phase.measuredCharacters * 60000 / phase.typingMs : null, 'typingRate') }) });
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
      [t('conventionalWords'), quantity(stats.conventionalWordsPerMinute, 'wordRate'), t('conventionalWordsNote')],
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
      [t('externalEdits'), number(stats.externalEdits)],
      [t('unknownEdits'), number(stats.unknownEdits), t('unknownEditsNote')], [t('importedStates'), number(stats.importedStates), t('importedStatesNote')]
    ]);
    details.createEl('p', { text: t('analysisTimingHelp', { threshold: number(stats.pauseThresholdMs / 1000) }) });
    details.createEl('p', { text: t('analysisLimits') });
    details.createEl('p', { text: t('distributionLimits') });
    if (stats.incompleteTail) this.contentEl.createEl('p', { text: t('incompleteAnalysis') });
    if (stats.clockRegressions) this.contentEl.createEl('p', { text: t('clockWarning') });
    details.createEl('h3', { text: t('footnotes') });
    const footnotes = details.createEl('ol');
    for (const note of notes) footnotes.createEl('li', { text: note });
  }

  private stop(): void {
    this.worker?.terminate();
    this.worker = undefined;
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = undefined;
  }

  async onClose(): Promise<void> {
    this.generation++;
    this.stop();
    this.contentEl.empty();
  }
}
