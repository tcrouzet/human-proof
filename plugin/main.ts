import { setLocale, t } from './i18n';
import { addIcon, getLanguage, Notice, Plugin, TFile, TFolder, type Menu } from 'obsidian';
import humanProofIcon from '../icon.svg';
import { Recorder } from './capture';
import { captureExtension } from './editor';
import { historyRoot, HistoryStore, validVaultFolder } from './history';
import { HumanProofSettings } from './settings';
import { ReplayView, replayViewType } from './replay/view';
import { AnalysisView, analysisViewType } from './analysis-view';

export default class HumanProofPlugin extends Plugin {
  recorder?: Recorder;
  trackedFolders: string[] = [];
  pauseThresholdSeconds = 5;
  doomedColor = '#ffea00';
  doomedEnabled = true;
  private failure = '';

  async onload(): Promise<void> {
    setLocale(getLanguage());
    addIcon('human-proof', humanProofIcon);
    const saved: unknown = await this.loadData();
    if (saved && typeof saved === 'object') {
      const data = saved as Record<string, unknown>;
      if (typeof data.doomedEnabled === 'boolean') this.doomedEnabled = data.doomedEnabled;
      if (typeof data.doomedColor === 'string' && /^#[0-9a-f]{6}$/i.test(data.doomedColor)) this.doomedColor = data.doomedColor;
      if (typeof data.pauseThresholdSeconds === 'number' && Number.isFinite(data.pauseThresholdSeconds * 1000) && data.pauseThresholdSeconds > 0) {
        this.pauseThresholdSeconds = data.pauseThresholdSeconds;
      }
      if (Array.isArray(data.trackedFolders)) {
        this.trackedFolders = [...new Set(data.trackedFolders.filter((folder: unknown): folder is string => this.canTrackFolder(folder)))];
      }
    }
    await this.saveSettings();
    this.addSettingTab(new HumanProofSettings(this));
    this.registerView(replayViewType, leaf => new ReplayView(leaf, path => this.readHistory(path), () => this.pauseThresholdSeconds, () => this.doomedColor, () => this.doomedEnabled));
    this.registerView(analysisViewType, leaf => new AnalysisView(leaf, path => this.readHistory(path), () => this.pauseThresholdSeconds, (path, sequence) => this.openReplay(path, sequence)));
    const replayMenu = (menu: Menu, file: TFile | null) => {
      if (file?.extension.toLowerCase() !== 'md') return;
      menu.addItem(item => {
        item.setTitle('Human Proof').setIcon('human-proof');
        const submenu = (item as typeof item & { setSubmenu(): Menu }).setSubmenu();
        submenu.addItem(action => action.setTitle(t('replay')).setIcon('play').onClick(() => {
          void this.openReplay(file.path).catch(error => new Notice(String(error)));
        }));
        submenu.addItem(action => action.setTitle(t('analysis')).setIcon('chart-no-axes-combined').onClick(() => {
          const leaf = this.app.workspace.getLeavesOfType(analysisViewType)[0] ?? this.app.workspace.getLeaf('split');
          void leaf.setViewState({ type: analysisViewType, active: true, state: { path: file.path } })
            .then(() => this.app.workspace.revealLeaf(leaf)).catch(error => new Notice(String(error)));
        }));
      });
    };
    this.registerEvent(this.app.workspace.on('file-menu', (menu, file) => replayMenu(menu, file instanceof TFile ? file : null)));
    this.registerEvent(this.app.workspace.on('editor-menu', (menu, _editor, info) => replayMenu(menu, info.file)));

    this.addCommand({ id: 'flush-history', name: t('flushHistory'), callback: () => { void this.recorder?.flush().catch(error => this.report(error)); } });
    try { await this.start(); } catch (error) { this.report(error); }
    this.registerEditorExtension(captureExtension(() => this.recorder, path => this.isTracked(path)));
    this.registerEvent(this.app.vault.on('rename', (file, oldPath) => {
      if ((file instanceof TFolder || /\.md$/i.test(oldPath) || /\.md$/i.test(file.path))
        && (this.affectsTrackedPath(oldPath) || this.affectsTrackedPath(file.path))) {
        this.recorder?.rename(oldPath, file.path, file instanceof TFolder);
      }
      const moved = this.trackedFolders.map(folder => folder === oldPath || folder.startsWith(oldPath + '/') ? file.path + folder.slice(oldPath.length) : folder);
      if (moved.some((folder, index) => folder !== this.trackedFolders[index])) {
        void this.setTrackedFolders(moved).catch(error => this.report(error));
      }
    }));
    this.registerEvent(this.app.vault.on('delete', file => {
      if ((file instanceof TFolder || /\.md$/i.test(file.path)) && this.affectsTrackedPath(file.path)) {
        void this.recorder?.forget(file.path).catch(error => this.report(error));
      }
      const remaining = this.trackedFolders.filter(folder => folder !== file.path && !folder.startsWith(file.path + '/'));
      if (remaining.length !== this.trackedFolders.length) void this.setTrackedFolders(remaining).catch(error => this.report(error));
    }));
    this.registerDomEvent(document, 'visibilitychange', () => {
      if (document.hidden) void this.recorder?.flush().catch(error => this.report(error));
    });
    this.registerDomEvent(window, 'pagehide', () => { void this.recorder?.flush().catch(error => this.report(error)); });
  }

  private async openReplay(path: string, sequence?: number): Promise<void> {
    const leaf = this.app.workspace.getLeavesOfType(replayViewType)[0] ?? this.app.workspace.getLeaf('split');
    await leaf.setViewState({ type: replayViewType, active: true, state: { path, sequence } });
    await this.app.workspace.revealLeaf(leaf);
  }

  private async readHistory(path: string): Promise<string | null> {
    await this.recorder?.flush();
    return new HistoryStore(this.app.vault.adapter).read(path);
  }

  private async start(): Promise<void> {
    const store = new HistoryStore(this.app.vault.adapter);
    await store.open();
    this.recorder = new Recorder(store, () => {
      if (this.recorder?.error && !this.failure) this.report(new Error(this.recorder.error));
    });
    this.failure = '';
  }

  canTrackFolder(folder: unknown): folder is string {
    return validVaultFolder(folder, this.app.vault.configDir)
      && folder !== historyRoot && !folder.startsWith(historyRoot + '/');
  }

  isTracked(path: string): boolean {
    return this.canTrackFolder(path)
      && this.trackedFolders.some(folder => path.startsWith(folder + '/'));
  }

  private affectsTrackedPath(path: string): boolean {
    return this.isTracked(path) || this.trackedFolders.some(folder => folder === path || folder.startsWith(path + '/'));
  }

  async setTrackedFolders(folders: string[]): Promise<void> {
    if (!folders.every(folder => this.canTrackFolder(folder))) throw new Error(t('invalidTrackedFolders'));
    const trackedFolders = [...new Set(folders)];
    const previous = this.trackedFolders;
    this.trackedFolders = trackedFolders;
    this.recorder?.restrict(path => this.isTracked(path));
    try { await this.saveSettings(); }
    catch (error) {
      if (this.trackedFolders === trackedFolders) {
        this.trackedFolders = previous;
        this.recorder?.restrict(path => this.isTracked(path));
      }
      throw error;
    }
  }

  private saveSettings(): Promise<void> {
    return this.saveData({ trackedFolders: this.trackedFolders, pauseThresholdSeconds: this.pauseThresholdSeconds, doomedColor: this.doomedColor, doomedEnabled: this.doomedEnabled });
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
    if (!/^#[0-9a-f]{6}$/i.test(color)) throw new RangeError(t('invalidDoomedColor'));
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
    return this.trackedFolders.length ? t('captureActive') : t('noTrackedFolders');
  }

  private report(error: unknown): void {
    this.failure = error instanceof Error ? error.message : String(error);
    new Notice(t('pluginError', { error: this.failure }), 10000);
  }

  onunload(): void {
    void this.recorder?.close().catch(error => this.report(error));
  }
}
