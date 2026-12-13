import { setLocale, t } from './i18n';
import { addIcon, getLanguage, MarkdownView, Notice, Plugin, TFile, TFolder, type Menu, type TAbstractFile } from 'obsidian';
import humanProofIcon from '../icon.svg';
import { offerExport, RecordedNotePicker, ValidateRecordingDialog } from './export-dialog';
import type { CheckedRecording } from './recording-export';
import { NotePanel } from './note-panel';
import { Recorder } from './capture';
import { captureExtension } from './editor';
import { containsControlCharacter, historyRoot, HistoryStore, listRecordedNotes, validVaultFolder } from './history';
import { HumanProofSettings } from './settings';
import { ReplayView, replayViewType } from './replay/view';
import { AnalysisView, analysisViewType } from './analysis-view';
import { CheckpointStore } from './checkpoint-store';
import { CheckpointSender, validTimestampInterval } from './checkpoint-sender';
import { CheckpointVerifier } from './checkpoint-verifier';
import { CheckpointView, checkpointViewType } from './checkpoint-view';
import { excludedByFolder, excludesPath, pausedMarkerPaths, setPathTracking, trackingMarkerPaths, tracksPath, type CaptureExclusions } from './tracking';

const importedPrefix = '/human-proof-import/';
const hexColor = /^#[0-9a-f]{6}$/i;
const explorerRow = '.nav-folder-title[data-path], .nav-file-title[data-path$=".md" i]';
const markerClass = 'human-proof-tracked';
const pausedClass = 'human-proof-paused';
const markerColor = '--human-proof-follow-color';

export default class HumanProofPlugin extends Plugin {
  recorder?: Recorder;
  private trackingRules = new Map<string, boolean>();
  exclusions: CaptureExclusions = { paths: new Set(), prefixes: [] };
  private trackingExplorers = new Map<HTMLElement, MutationObserver>();
  private markerPaths = new Set<string>();
  private recordedNotes = new Set<string>();
  private pausedPaths = new Set<string>();
  private markersActive = true;
  private trackingFrame: number | undefined;
  trackingMarkerColor?: string;
  private settingsWrite: Promise<void> = Promise.resolve();
  pauseThresholdSeconds = 5;
  doomedColor = '#ffea00';
  doomedEnabled = true;
  timestampMode: 'manual' | 'automatic' = 'manual';
  timestampIntervalMinutes = 15;
  private checkpointSender?: CheckpointSender;
  private failure = '';
  private imported?: { path: string; recording: CheckedRecording };

  async onload(): Promise<void> {
    setLocale(getLanguage());
    addIcon('human-proof', humanProofIcon);
    const saved: unknown = await this.loadData();
    if (saved && typeof saved === 'object') {
      const data = saved as Record<string, unknown>;
      if (typeof data.doomedEnabled === 'boolean') this.doomedEnabled = data.doomedEnabled;
      if (data.timestampMode === 'automatic') this.timestampMode = 'automatic';
      if (validTimestampInterval(data.timestampIntervalMinutes)) this.timestampIntervalMinutes = data.timestampIntervalMinutes;
      if (typeof data.doomedColor === 'string' && hexColor.test(data.doomedColor)) this.doomedColor = data.doomedColor;
      if (typeof data.trackingMarkerColor === 'string' && hexColor.test(data.trackingMarkerColor)) this.trackingMarkerColor = data.trackingMarkerColor;
      if (typeof data.pauseThresholdSeconds === 'number' && Number.isFinite(data.pauseThresholdSeconds * 1000) && data.pauseThresholdSeconds > 0) {
        this.pauseThresholdSeconds = data.pauseThresholdSeconds;
      }
      if (Array.isArray(data.trackingRules)) {
        for (const rule of data.trackingRules) {
          if (Array.isArray(rule) && this.canTrackPath(rule[0]) && typeof rule[1] === 'boolean') this.trackingRules.set(rule[0], rule[1]);
        }
      } else if (Array.isArray(data.trackedFolders)) {
        for (const path of data.trackedFolders) if (this.canTrackPath(path)) this.trackingRules.set(path, true);
      }
      this.exclusions = {
        paths: new Set(Array.isArray(data.excludedPaths) ? data.excludedPaths.filter(path => this.canTrackPath(path)) : []),
        prefixes: Array.isArray(data.excludedPrefixes) ? data.excludedPrefixes.filter(this.validPrefix) : []
      };
    }
    await this.saveSettings();
    this.addSettingTab(new HumanProofSettings(this));
    const { workspace } = this.app;
    const panel = new NotePanel(workspace, [analysisViewType, replayViewType, checkpointViewType], path =>
      path && !path.startsWith(importedPrefix) ? this.app.vault.getFileByPath(path) : workspace.getActiveFile());
    this.registerView(replayViewType, leaf => new ReplayView(leaf, path => this.readHistory(path), () => this.pauseThresholdSeconds, () => this.doomedColor, () => this.doomedEnabled));
    this.registerView(analysisViewType, leaf => new AnalysisView(leaf, path => this.readHistory(path), () => this.pauseThresholdSeconds,
      (path, sequence) => panel.open(replayViewType, path, sequence), path => this.imported?.path === path ? this.imported.recording : undefined));
    const checkpoints = new CheckpointStore(this.app.vault.adapter, this.app.vault.configDir);
    const durable = <T>(work: () => Promise<T>) => {
      if (!this.recorder) return Promise.reject(new Error(t('checkpointStorageUnavailable')));
      return this.recorder.withDurableHistory(work);
    };
    const verifier = new CheckpointVerifier(checkpoints, this.app.vault, durable, paths => this.refreshCheckpoints(paths),
      async (file, submittedBytes) => {
        if (this.timestampMode === 'automatic' && this.isTracked(file.path) && await checkpoints.hasLaterEntries(file.path, submittedBytes)) {
          this.checkpointSender?.enqueue(file);
        }
      });
    this.register(() => verifier.close());
    this.registerDomEvent(window, 'online', () => verifier.request());
    const sender = new CheckpointSender(checkpoints, durable, file => this.timestampMode === 'automatic' && file.extension.toLowerCase() === 'md'
      && this.isTracked(file.path) && this.app.vault.getFileByPath(file.path) === file, file => {
      verifier.request();
      this.refreshCheckpoints(new Set([file.path]));
    });
    this.checkpointSender = sender;
    sender.configure(this.timestampMode === 'automatic' ? this.timestampIntervalMinutes : undefined);
    this.registerView(checkpointViewType, leaf => new CheckpointView(leaf, checkpoints, file => sender.send(file),
      (note, id) => verifier.issue(note, id), () => this.timestampMode === 'manual'));
    const exportNote = (file: TFile) => {
      offerExport(this.app, file.basename + '.humanproof', async () => {
        const bundle = await durable(() => checkpoints.exportRecording(file.path));
        return JSON.stringify(bundle);
      });
    };
    const verifyProof = () => {
      new ValidateRecordingDialog(this.app, async recording => {
        const path = importedPrefix + crypto.randomUUID() + '/' + recording.note.split('/').pop();
        this.imported = { path, recording };
        await panel.open(analysisViewType, path);
      }).open();
    };
    const humanProofMenu = (menu: Menu, file: TAbstractFile | null, explorer = false) => {
      const note = file instanceof TFile && file.extension.toLowerCase() === 'md';
      const folder = file instanceof TFolder && !file.isRoot();
      const canChangeTracking = explorer && (note || folder) && this.canTrackPath(file.path);
      menu.addItem(item => {
        item.setTitle('Human Proof').setIcon('human-proof');
        const submenu = (item as typeof item & { setSubmenu(): Menu }).setSubmenu();
        submenu.addItem(action => action.setTitle(t('validateRecording')).setIcon('shield-check').onClick(verifyProof));
        if (canChangeTracking) {
          const excluded = excludesPath(this.exclusions, file.path);
          const blockedByFolder = excludedByFolder(this.trackingRules, file.path);
          const followed = folder ? this.affectsTrackedPath(file.path) : tracksPath(this.trackingRules, file.path);
          const paused = this.pausedPaths.has(file.path);
          submenu.addItem(action => action.setTitle(t(excluded ? 'excludedByFilters' : blockedByFolder ? 'excludedByFolder' : followed ? 'stopTracking' : paused ? 'resumeTracking' : folder ? 'trackFolder' : 'trackNote'))
            .setDisabled(excluded || blockedByFolder)
            .setIcon(followed ? 'circle-stop' : paused ? 'play' : 'circle-dot').onClick(() => {
              if (!this.canTrackPath(file.path) || excludesPath(this.exclusions, file.path) || excludedByFolder(this.trackingRules, file.path)) return;
              void this.updateTracking(setPathTracking(this.trackingRules, file.path, !followed)).catch(error => new Notice(String(error)));
            }));
        }
        if (!note) {
          if (folder && this.pausedPaths.has(file.path)) submenu.addItem(action =>
            action.setTitle(t('exportRecording')).setIcon('download').onClick(() => {
              const notes = this.recordedFiles(file.path + '/');
              if (notes.length === 1) exportNote(notes[0]);
              else new RecordedNotePicker(this.app, notes, exportNote).open();
            }));
          return;
        }
        submenu.addItem(action => action.setTitle(t('replay')).setIcon('play').onClick(() => {
          void panel.open(replayViewType, file.path).catch(error => new Notice(String(error)));
        }));
        submenu.addItem(action => action.setTitle(t('analysis')).setIcon('chart-no-axes-combined').onClick(() => {
          void panel.open(analysisViewType, file.path).catch(error => new Notice(String(error)));
        }));
        submenu.addItem(action => action.setTitle(t('checkpoints')).setIcon('fingerprint').onClick(() => {
          void panel.open(checkpointViewType, file.path).catch(error => new Notice(String(error)));
        }));
        submenu.addItem(action => action.setTitle(t('exportRecording')).setIcon('download').onClick(() => {
          exportNote(file);
        }));
      });
    };
    this.registerEvent(this.app.workspace.on('file-menu', (menu, file, source) => humanProofMenu(menu, file, source === 'file-explorer-context-menu')));
    this.registerEvent(this.app.workspace.on('files-menu', menu => humanProofMenu(menu, null)));
    this.registerEvent(this.app.workspace.on('editor-menu', (menu, _editor, info) => humanProofMenu(menu, info.file)));
    this.addCommand({ id: 'validate-recording', name: t('validateRecording'), callback: verifyProof });
    this.addRibbonIcon('shield-check', t('validateRecording'), verifyProof);
    this.addCommand({ id: 'list-checkpoints', name: t('checkpoints'), callback: () => {
      void panel.open(checkpointViewType, '').catch(error => new Notice(String(error)));
    } });
    workspace.onLayoutReady(() => {
      panel.restore();
      this.registerEvent(workspace.on('active-leaf-change', leaf => {
        if (leaf?.view instanceof MarkdownView) panel.noteActivated(leaf.view.file);
      }));
      this.registerEvent(workspace.on('file-open', file => {
        if (file && workspace.getActiveViewOfType(MarkdownView)?.file === file) panel.noteActivated(file);
      }));
    });
    this.markerPaths = trackingMarkerPaths(this.trackingRules, this.exclusions);
    const syncExplorers = () => { if (this.markersActive) this.syncTrackingExplorers(); };
    this.app.workspace.onLayoutReady(syncExplorers);
    this.registerEvent(this.app.workspace.on('layout-change', syncExplorers));
    this.registerEvent(this.app.workspace.on('window-open', syncExplorers));
    this.registerEvent(this.app.workspace.on('window-close', (_window, win) => {
      for (const root of this.trackingExplorers.keys()) {
        if (root.ownerDocument === win.document) this.clearTrackingExplorer(root);
      }
    }));
    this.register(() => {
      this.markersActive = false;
      if (this.trackingFrame !== undefined) window.cancelAnimationFrame(this.trackingFrame);
      for (const root of this.trackingExplorers.keys()) this.clearTrackingExplorer(root);
    });

    this.addCommand({ id: 'flush-history', name: t('flushHistory'), callback: () => { void this.recorder?.flush().catch(error => this.report(error)); } });
    try { await this.start(); } catch (error) { this.report(error); }
    this.app.workspace.onLayoutReady(() => {
      verifier.request();
      void this.recorder?.withDurableHistory(async () => {
        const notes = await listRecordedNotes(this.app.vault.adapter);
        if (!this.markersActive) return;
        this.recordedNotes = notes;
        this.scheduleTrackingMarkers();
      }).catch(error => console.error('Human Proof', error));
    });
    this.registerEditorExtension(captureExtension(() => this.recorder, path => this.isTracked(path)));
    this.registerEvent(this.app.vault.on('rename', (file, oldPath) => {
      if ((file instanceof TFolder || /\.md$/i.test(oldPath) || /\.md$/i.test(file.path))
        && this.canTrackPath(oldPath) && this.canTrackPath(file.path)) {
        this.recorder?.rename(oldPath, file.path, file instanceof TFolder);
      }
      this.moveTrackingRules(oldPath, file.path);
    }));
    this.registerEvent(this.app.vault.on('delete', file => {
      if ((file instanceof TFolder || /\.md$/i.test(file.path)) && this.affectsTrackedPath(file.path)) {
        void this.recorder?.forget(file.path).catch(error => this.report(error));
      }
      this.moveTrackingRules(file.path);
      if (this.pausedPaths.size) this.scheduleTrackingMarkers();
    }));
    this.registerEvent(this.app.vault.on('create', file => {
      if (file instanceof TFile && this.recordedNotes.has(file.path.replace(/\.md$/i, '.md'))) this.scheduleTrackingMarkers();
    }));
    this.registerDomEvent(document, 'visibilitychange', () => {
      if (document.hidden) void this.recorder?.flush().catch(error => this.report(error));
    });
    this.registerDomEvent(window, 'pagehide', () => { void this.recorder?.flush().catch(error => this.report(error)); });
  }

  private async readHistory(path: string): Promise<string | null> {
    if (path.startsWith(importedPrefix)) {
      if (this.imported?.path !== path) throw new Error(t('reopenRecording'));
      return this.imported.recording.journal;
    }
    await this.recorder?.flush();
    return new HistoryStore(this.app.vault.adapter, this.app.vault.configDir).read(path);
  }

  private refreshCheckpoints(paths?: ReadonlySet<string>): void {
    for (const leaf of this.app.workspace.getLeavesOfType(checkpointViewType)) {
      if (leaf.view instanceof CheckpointView) leaf.view.refresh(paths);
    }
  }

  private async start(): Promise<void> {
    const store = new HistoryStore(this.app.vault.adapter, this.app.vault.configDir, {
      written: path => {
        const note = path.replace(/\.md$/i, '.md');
        if (this.recordedNotes.has(note)) return;
        this.recordedNotes.add(note);
        if (!this.isTracked(path)) this.scheduleTrackingMarkers();
      },
      moved: (from, to, folder) => {
        if (!folder) {
          this.recordedNotes.delete(from.replace(/\.md$/i, '.md'));
          this.recordedNotes.add(to.replace(/\.md$/i, '.md'));
        } else {
          for (const note of [...this.recordedNotes]) {
            if (!note.startsWith(from + '/')) continue;
            this.recordedNotes.delete(note);
            this.recordedNotes.add(to + note.slice(from.length));
          }
        }
        this.scheduleTrackingMarkers();
      }
    });
    await store.open();
    this.recorder = new Recorder(store, () => {
      if (this.recorder?.error && !this.failure) this.report(new Error(this.recorder.error));
    }, path => {
      if (this.timestampMode === 'automatic') {
        const file = this.app.vault.getFileByPath(path);
        if (file) this.checkpointSender?.enqueue(file);
      } else {
        for (const leaf of this.app.workspace.getLeavesOfType(checkpointViewType)) {
          if (leaf.view instanceof CheckpointView) leaf.view.editsSaved(path);
        }
      }
    });
    this.failure = '';
  }

  private canTrackPath(path: unknown): path is string {
    return validVaultFolder(path, this.app.vault.configDir)
      && path !== historyRoot && !path.startsWith(historyRoot + '/');
  }

  isTracked(path: string): boolean {
    return this.canTrackPath(path) && tracksPath(this.trackingRules, path) && !excludesPath(this.exclusions, path);
  }

  private affectsTrackedPath(path: string): boolean {
    if (this.isTracked(path)) return true;
    for (const [target, enabled] of this.trackingRules) if (enabled && target.startsWith(path + '/') && this.isTracked(target)) return true;
    return false;
  }

  private moveTrackingRules(from: string, to?: string): void {
    let rules: Map<string, boolean> | undefined;
    for (const [target, enabled] of this.trackingRules) {
      if (target !== from && !target.startsWith(from + '/')) continue;
      rules ??= new Map(this.trackingRules);
      rules.delete(target);
      const moved = to === undefined ? undefined : to + target.slice(from.length);
      if (this.canTrackPath(moved)) rules.set(moved, enabled);
    }
    let paths: Set<string> | undefined;
    for (const target of this.exclusions.paths) {
      if (target !== from && !target.startsWith(from + '/')) continue;
      paths ??= new Set(this.exclusions.paths);
      paths.delete(target);
      const moved = to === undefined ? undefined : to + target.slice(from.length);
      if (this.canTrackPath(moved)) paths.add(moved);
    }
    if (rules || paths) void this.updateTracking(rules ?? this.trackingRules, paths ? { ...this.exclusions, paths } : this.exclusions).catch(error => this.report(error));
  }

  private markExplorerRow(row: Element): void {
    const path = row.matches(explorerRow) ? row.getAttribute('data-path') ?? '' : '';
    row.classList.toggle(markerClass, this.markerPaths.has(path));
    row.classList.toggle(pausedClass, this.pausedPaths.has(path));
  }

  private clearTrackingExplorer(root: HTMLElement): void {
    this.trackingExplorers.get(root)?.disconnect();
    this.trackingExplorers.delete(root);
    root.style.removeProperty(markerColor);
    root.querySelectorAll(`.${markerClass}, .${pausedClass}`).forEach(row => row.classList.remove(markerClass, pausedClass));
  }

  private syncTrackingExplorers(refresh = false): void {
    const roots = new Set(this.markerPaths.size || this.pausedPaths.size
      ? this.app.workspace.getLeavesOfType('file-explorer').map(leaf => leaf.view.containerEl)
      : []);
    for (const root of this.trackingExplorers.keys()) {
      if (!roots.has(root)) this.clearTrackingExplorer(root);
    }
    for (const root of roots) {
      if (!this.trackingExplorers.has(root)) {
        const observer = new MutationObserver(records => {
          for (const record of records) {
            if (record.type === 'attributes' && record.target.instanceOf(Element)) this.markExplorerRow(record.target);
            for (const node of Array.from(record.addedNodes)) {
              if (!node.instanceOf(Element)) continue;
              if (node.matches(explorerRow)) this.markExplorerRow(node);
              node.querySelectorAll(explorerRow).forEach(row => this.markExplorerRow(row));
            }
          }
        });
        observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-path'] });
        this.trackingExplorers.set(root, observer);
      } else if (!refresh) continue;
      root.setCssProps({ [markerColor]: this.trackingMarkerColor ?? '' });
      root.querySelectorAll(explorerRow).forEach(row => this.markExplorerRow(row));
    }
  }

  private recordedFiles(prefix = ''): TFile[] {
    const notes: TFile[] = [];
    for (const path of this.recordedNotes) {
      if (!path.startsWith(prefix)) continue;
      for (const extension of ['.md', '.MD', '.Md', '.mD']) {
        const file = this.app.vault.getFileByPath(path.slice(0, -3) + extension);
        if (file) { notes.push(file); break; }
      }
    }
    return notes;
  }

  private scheduleTrackingMarkers(): void {
    if (!this.markersActive) return;
    this.trackingFrame ??= window.requestAnimationFrame(() => {
      this.trackingFrame = undefined;
      this.markerPaths = trackingMarkerPaths(this.trackingRules, this.exclusions);
      this.pausedPaths = pausedMarkerPaths(this.trackingRules, this.exclusions, this.recordedFiles().map(note => note.path));
      this.syncTrackingExplorers(true);
    });
  }

  private applyTracking(rules: Map<string, boolean>, exclusions: CaptureExclusions): void {
    this.trackingRules = rules;
    this.exclusions = exclusions;
    this.recorder?.restrict(path => this.isTracked(path));
    this.scheduleTrackingMarkers();
  }

  private async updateTracking(rules: Map<string, boolean>, exclusions = this.exclusions): Promise<void> {
    const previous = this.trackingRules;
    const previousExclusions = this.exclusions;
    this.applyTracking(rules, exclusions);
    try { await this.saveSettings(); }
    catch (error) {
      if (this.trackingRules === rules && this.exclusions === exclusions) this.applyTracking(previous, previousExclusions);
      throw error;
    }
  }

  private validPrefix(this: void, prefix: unknown): prefix is string {
    return typeof prefix === 'string' && prefix.length > 0 && !/[/\\]/.test(prefix) && !containsControlCharacter(prefix);
  }

  async setExclusions(kind: 'paths' | 'prefixes', lines: string): Promise<void> {
    const paths = lines.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    const values = [...new Set(kind === 'paths' ? paths.map(path => path.length > 1 ? path.replace(/\/$/, '') : path) : paths)];
    if (kind === 'paths' && !values.every(path => this.canTrackPath(path))) throw new Error(t('invalidExcludedPaths'));
    if (kind === 'prefixes' && !values.every(this.validPrefix)) throw new Error(t('invalidExcludedPrefixes'));
    const filters = kind === 'paths' ? { ...this.exclusions, paths: new Set(values) } : { ...this.exclusions, prefixes: values };
    await this.updateTracking(this.trackingRules, filters);
  }

  private saveSettings(): Promise<void> {
    const data = { trackingRules: [...this.trackingRules], excludedPaths: [...this.exclusions.paths], excludedPrefixes: this.exclusions.prefixes,
      trackingMarkerColor: this.trackingMarkerColor,
      pauseThresholdSeconds: this.pauseThresholdSeconds, doomedColor: this.doomedColor, doomedEnabled: this.doomedEnabled,
      timestampMode: this.timestampMode, timestampIntervalMinutes: this.timestampIntervalMinutes };
    const write = this.settingsWrite.then(() => this.saveData(data));
    this.settingsWrite = write.catch(() => {});
    return write;
  }

  async setTrackingMarkerColor(color?: string): Promise<void> {
    if (color !== undefined && !hexColor.test(color)) throw new RangeError(t('invalidTrackingMarkerColor'));
    const previous = this.trackingMarkerColor;
    this.trackingMarkerColor = color;
    this.scheduleTrackingMarkers();
    try { await this.saveSettings(); }
    catch (error) {
      if (this.trackingMarkerColor === color) {
        this.trackingMarkerColor = previous;
        this.scheduleTrackingMarkers();
      }
      throw error;
    }
  }

  async setDoomedEnabled(enabled: boolean): Promise<void> {
    const previous = this.doomedEnabled;
    this.doomedEnabled = enabled;
    try { await this.saveSettings(); }
    catch (error) { if (this.doomedEnabled === enabled) this.doomedEnabled = previous; throw error; }
    for (const leaf of this.app.workspace.getLeavesOfType(replayViewType)) {
      if (leaf.view instanceof ReplayView) leaf.view.updateDoomedEnabled();
    }
  }

  async setTimestamping(mode: 'manual' | 'automatic', minutes: number): Promise<void> {
    if (!validTimestampInterval(minutes)) throw new RangeError(t('invalidTimestampInterval'));
    const previousMode = this.timestampMode;
    const previousMinutes = this.timestampIntervalMinutes;
    this.timestampMode = mode;
    this.timestampIntervalMinutes = minutes;
    try { await this.saveSettings(); }
    catch (error) {
      if (this.timestampMode === mode && this.timestampIntervalMinutes === minutes) {
        this.timestampMode = previousMode;
        this.timestampIntervalMinutes = previousMinutes;
        this.checkpointSender?.configure(previousMode === 'automatic' ? previousMinutes : undefined);
        this.refreshCheckpoints();
      }
      throw error;
    }
    if (this.timestampMode === mode && this.timestampIntervalMinutes === minutes) {
      this.checkpointSender?.configure(mode === 'automatic' ? minutes : undefined);
      this.refreshCheckpoints();
    }
  }

  async setPauseThresholdSeconds(seconds: number): Promise<void> {
    if (!Number.isFinite(seconds * 1000) || seconds <= 0) throw new RangeError(t('invalidSeconds'));
    const previous = this.pauseThresholdSeconds;
    this.pauseThresholdSeconds = seconds;
    try { await this.saveSettings(); }
    catch (error) {
      if (this.pauseThresholdSeconds === seconds) this.pauseThresholdSeconds = previous;
      throw error;
    }
    for (const leaf of this.app.workspace.getLeavesOfType(replayViewType)) {
      if (leaf.view instanceof ReplayView) leaf.view.updatePauseThreshold();
    }
  }

  async setDoomedColor(color: string): Promise<void> {
    if (!hexColor.test(color)) throw new RangeError(t('invalidDoomedColor'));
    const previous = this.doomedColor;
    this.doomedColor = color;
    try { await this.saveSettings(); }
    catch (error) {
      if (this.doomedColor === color) this.doomedColor = previous;
      throw error;
    }
    for (const leaf of this.app.workspace.getLeavesOfType(replayViewType)) {
      if (leaf.view instanceof ReplayView) leaf.view.updateDoomedColor();
    }
  }

  status(): string {
    const failure = this.failure || this.recorder?.error;
    if (failure) return t('captureStopped', { error: failure });
    if (!this.recorder) return t('initializing');
    return [...this.trackingRules.keys()].some(path => this.isTracked(path)) ? t('captureActive') : t('noTrackedItems');
  }

  private report(error: unknown): void {
    this.failure = error instanceof Error ? error.message : String(error);
    new Notice(t('pluginError', { error: this.failure }), 10000);
  }

  onunload(): void {
    this.checkpointSender?.configure();
    this.checkpointSender = undefined;
    void this.recorder?.close().catch(error => this.report(error));
  }
}
