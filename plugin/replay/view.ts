import { addPanelClose } from '../panel-close';
import { t, getLocale } from '../i18n';
import { ChangeSet, EditorState } from '@codemirror/state';
import { EditorView, highlightActiveLine } from '@codemirror/view';
import { ItemView, Notice, setIcon, setTooltip, type ViewStateResult, type WorkspaceLeaf } from 'obsidian';
import { PLAYBACK_RATES, ReplayController } from './controller';
import { PauseMarker, pauseMarkers, setPauseMarker } from './pause-marker';
import { toolHighlights, toolMarks } from './tool-editor';
import { ToolHistory } from './tool-history';
import { replayRecording } from './journal';
import { DoomedPresentation } from './doomed-presentation';
import { doomedHighlights, doomedRanges } from './doomed-editor';
import type { DoomedRange } from './doomed';
import { DoomedWorker } from './doomed-worker-client';

export const replayViewType = 'human-proof-replay';

interface ViewTimer {
  window: Window;
  id: number;
}

export class ReplayView extends ItemView {
  private path = '';
  private player?: ReplayController;
  private document?: EditorView;
  private unsubscribe?: () => void;
  private generation = 0;
  private sequence = -1;
  private tools?: ToolHistory;
  private incomplete = false;
  private message!: HTMLElement;
  private play!: HTMLButtonElement;
  private previous!: HTMLButtonElement;
  private next!: HTMLButtonElement;
  private timeline!: HTMLInputElement;
  private rate!: HTMLSelectElement;
  private readonly comparisons = new DoomedWorker();
  private readonly doomed = new DoomedPresentation((sequence, steps) => this.comparisons.compare(sequence, steps), () => this.requestRender());
  private displayedRanges?: readonly DoomedRange[];
  private frame?: ViewTimer;

  constructor(leaf: WorkspaceLeaf, private readonly read: (path: string) => Promise<string | null>, private readonly pauseThreshold: () => number,
    private readonly doomedColor: () => string,
    private readonly openAnalysis: (path: string) => Promise<void>) {
    super(leaf);
    addPanelClose(this, t('closeReplay'));
  }

  getViewType(): string { return replayViewType; }
  getDisplayText(): string { return this.path ? t('replayTitle', { name: this.path.split('/').pop()! }) : 'Human Proof'; }
  getIcon(): string { return 'human-proof'; }
  getState(): Record<string, unknown> { return { path: this.path }; }

  async onOpen(): Promise<void> {
    this.contentEl.empty();
    this.contentEl.addClass('human-proof-replay');
    this.updateDoomedColor();
    this.message = this.contentEl.createDiv({ attr: { role: 'status' } });
    const controls = this.contentEl.createDiv({ cls: 'human-proof-replay-controls' });
    const analysis = controls.createEl('button', { text: t('backToAnalysis'), attr: { type: 'button' } });
    this.registerDomEvent(analysis, 'click', () => {
      this.player?.pause();
      void this.openAnalysis(this.path).catch(error => new Notice(String(error)));
    });
    const iconButton = (icon: string, label: string) => {
      const button = controls.createEl('button', { cls: 'clickable-icon', attr: { type: 'button' } });
      this.setControlIcon(button, icon, label);
      return button;
    };
    this.previous = iconButton('skip-back', t('previous'));
    this.play = iconButton('play', t('play'));
    this.next = iconButton('skip-forward', t('next'));
    this.timeline = controls.createEl('input', { type: 'range', attr: { min: '0', max: '0', step: '1', 'aria-label': t('replayPosition') } });
    this.rate = controls.createEl('select', { attr: { 'aria-label': t('replaySpeed') } });
    for (const rate of PLAYBACK_RATES) this.rate.createEl('option', { attr: { value: String(rate) }, text: rate + '×' });
    this.rate.value = '10';
    const editor = this.contentEl.createDiv({ cls: 'human-proof-replay-document' });
    this.document = new EditorView({ parent: editor, state: EditorState.create({ extensions: [
      EditorState.readOnly.of(true), EditorView.editable.of(false), EditorView.lineWrapping, highlightActiveLine(), doomedHighlights, toolHighlights, pauseMarkers
    ] }) });
    this.registerDomEvent(this.play, 'click', () => this.player?.togglePlayback());
    this.registerDomEvent(this.previous, 'click', () => this.player?.previous());
    this.registerDomEvent(this.next, 'click', () => this.player?.next());
    this.registerDomEvent(this.timeline, 'input', () => this.player?.requestSeek(Number(this.timeline.value)));
    this.registerDomEvent(this.timeline, 'change', () => this.player?.commitSeek());
    this.registerDomEvent(this.rate, 'change', () => this.player?.setRate(Number(this.rate.value)));
    this.render();
  }

  async setState(state: { path?: unknown; sequence?: unknown }, result: ViewStateResult): Promise<void> {
    const generation = ++this.generation;
    this.cancelFrame();
    this.unsubscribe?.();
    this.player?.dispose();
    this.doomed.dispose();
    this.comparisons.dispose();
    this.player = undefined;
    this.tools = undefined;
    this.sequence = -1;
    this.path = typeof state.path === 'string' ? state.path : '';
    this.document?.dispatch({ changes: { from: 0, to: this.document.state.doc.length, insert: '' }, selection: { anchor: 0 }, effects: [setPauseMarker.of(null), toolMarks()] });
    this.render();
    this.message.setText(t('loadingHistory'));
    try {
      const source = this.path ? await this.read(this.path) : null;
      if (generation !== this.generation) return;
      if (source === null) throw new Error(t('noHistory'));
      const { recording, delays, toolSteps, incompleteTail } = replayRecording(source);
      this.incomplete = incompleteTail;
      this.player = new ReplayController(recording, {
        set: (callback, delay): ViewTimer => {
          const window = this.contentEl.win;
          return { window, id: window.setTimeout(callback, delay) };
        },
        clear: handle => {
          const timer = handle as ViewTimer;
          timer.window.clearTimeout(timer.id);
        }
      }, delays, this.pauseThreshold() * 1000);
      this.rate.value = String(this.player.state.rate);
      this.tools = new ToolHistory(this.player.recording.steps, toolSteps);
      if (state.sequence !== undefined) {
        if (typeof state.sequence !== 'number' || !Number.isSafeInteger(state.sequence)
          || state.sequence < 0 || state.sequence > recording.steps.length) throw new Error(t('invalidSequence'));
        this.player.select(state.sequence);
        this.player.play();
      }
      this.unsubscribe = this.player.subscribe(() => this.requestRender());
      this.render();
    } catch (error) {
      if (generation === this.generation) this.message.setText(error instanceof Error ? error.message : String(error));
    }
    await super.setState(state, result);
  }

  updatePauseThreshold(): void {
    this.player?.setPauseThreshold(this.pauseThreshold() * 1000);
  }

  updateDoomedColor(): void {
    this.contentEl.style.setProperty('--human-proof-doomed-color', this.doomedColor());
  }

  private setControlIcon(button: HTMLButtonElement, icon: string, label: string): void {
    if (button.getAttribute('aria-label') === label) return;
    setIcon(button, icon);
    setTooltip(button, label);
    button.setAttribute('aria-label', label);
  }

  private cancelFrame(): void {
    if (this.frame) this.frame.window.cancelAnimationFrame(this.frame.id);
    this.frame = undefined;
  }

  private requestRender(): void {
    if (this.frame) return;
    const window = this.contentEl.win;
    const id = window.requestAnimationFrame(() => {
      this.frame = undefined;
      try { this.render(); }
      catch (error) {
        this.unsubscribe?.();
        this.player?.pause();
        this.doomed.dispose();
        this.comparisons.dispose();
        this.play.disabled = this.previous.disabled = this.next.disabled = this.timeline.disabled = this.rate.disabled = true;
        this.message.setText(t('replayStopped', { error: error instanceof Error ? error.message : String(error) }));
      }
    });
    this.frame = { window, id };
  }

  private render(): void {
    const transport = this.player?.state;
    this.doomed.bind(transport?.error === null ? this.player : undefined);
    const doomed = this.doomed.display;
    const state = transport && doomed.snapshot ? { ...transport, ...doomed.snapshot } : transport;
    const valid = state !== undefined && !state.error;
    this.previous.disabled = !valid || state.sequence === 0;
    this.next.disabled = !valid || state.sequence === state.lastSequence;
    this.play.disabled = !valid || state.lastSequence === 0;
    const atEnd = state && state.sequence === state.lastSequence;
    if (state?.playing) this.setControlIcon(this.play, 'pause', t('pause'));
    else if (atEnd) this.setControlIcon(this.play, 'rotate-ccw', t('restart'));
    else this.setControlIcon(this.play, 'play', t('play'));
    this.timeline.disabled = this.rate.disabled = !valid;
    this.timeline.max = String(state?.lastSequence ?? 0);
    this.timeline.value = String(transport?.pendingSequence ?? transport?.sequence ?? 0);
    const imported = state && (state.sequence === 0 || this.player!.recording.steps[state.sequence - 1]?.kind === 'resume');
    this.message.setText(state?.error ?? (state ? [
      t('replayStatus', { sequence: state.sequence.toLocaleString(getLocale()), total: state.lastSequence.toLocaleString(getLocale()) }),
      imported ? t('replayImported') : '', this.incomplete ? t('replayIncomplete') : '', doomed.message
    ].filter(Boolean).join(' — ') : ''));
    if (!state || !this.document) return;
    this.document.dom.toggleClass('human-proof-replay-waiting', !!doomed.waiting);
    if (doomed.waiting) return;
    const paused = state.pauseMs !== null;
    const pauseChanged = paused !== (this.document.state.field(pauseMarkers).size > 0);
    if (state.sequence === this.sequence && !pauseChanged && this.displayedRanges === doomed.ranges) return;
    const step = this.player!.recording.steps[state.sequence - 1];
    const resume = step?.kind === 'resume' ? this.tools?.resume(step) : undefined;
    const firstChange = Math.min(resume?.diff?.inserted[0]?.from ?? Infinity, resume?.deletions[0] ?? Infinity);
    const anchor = Number.isFinite(firstChange) ? firstChange : step?.changes[step.changes.length - 1]?.toAfter ?? this.player!.recording.steps[state.sequence]?.changes[0]?.fromBefore ?? 0;
    const marker = state.pauseMs === null ? null : new PauseMarker(state.pauseMs, () => {
      this.player?.pause();
      this.play.focus();
    });
    const effects = [doomedRanges.of(doomed.ranges), setPauseMarker.of(marker)];
    if (state.sequence === this.sequence) {
      this.document.dispatch({ effects, ...(paused && pauseChanged ? { selection: { anchor }, scrollIntoView: true } : {}) });
      this.displayedRanges = doomed.ranges;
      return;
    }
    const forward = this.sequence >= 0 && state.sequence > this.sequence && (state.playing || state.sequence === this.sequence + 1);
    let changes: ChangeSet;
    if (forward) {
      changes = ChangeSet.empty(this.document.state.doc.length);
      for (let sequence = this.sequence; sequence < state.sequence; sequence++) {
        const edits = this.player!.recording.steps[sequence].changes;
        changes = changes.compose(ChangeSet.of(edits.map(change => ({ from: change.fromBefore, to: change.toBefore, insert: change.insertedText })), changes.newLength));
      }
    } else changes = ChangeSet.of({ from: 0, to: this.document.state.doc.length, insert: state.text }, this.document.state.doc.length);
    this.document.dispatch({ changes, selection: { anchor }, scrollIntoView: true, effects: [...effects, toolMarks(this.tools, step)] });
    this.sequence = state.sequence;
    this.displayedRanges = doomed.ranges;
  }

  async onClose(): Promise<void> {
    this.generation++;
    this.cancelFrame();
    this.unsubscribe?.();
    this.player?.dispose();
    this.doomed.dispose();
    this.comparisons.dispose();
    this.document?.destroy();
    this.contentEl.empty();
  }
}
