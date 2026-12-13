import { addPanelClose } from './panel-close';
import { ItemView, type TFile, type ViewStateResult, type WorkspaceLeaf } from 'obsidian';
import { bitcoinExplorer } from './bitcoin-proof';
import type { CheckpointStore } from './checkpoint-store';
import { getLocale, t } from './i18n';

export const checkpointViewType = 'human-proof-checkpoints';
export class CheckpointView extends ItemView {
  private path = '';
  private generation = 0;
  private sending = false;
  private refreshPending = false;
  private previousConfirmed = false;
  private editedSinceProbe = false;
  private submitButton?: HTMLButtonElement;

  constructor(leaf: WorkspaceLeaf, private readonly store: CheckpointStore,
    private readonly send: (file: TFile) => Promise<boolean>,
    private readonly issue: (note: string, id: string) => string | undefined,
    private readonly manualMode: () => boolean) {
    super(leaf);
    this.contentEl.addClass('human-proof-checkpoints');
    addPanelClose(this, t('closeCheckpoints'));
    this.registerDomEvent(this.contentEl.ownerDocument, 'selectionchange', () => this.refreshWhenReady());
  }

  getViewType(): string { return checkpointViewType; }
  getDisplayText(): string { return t('checkpoints'); }
  getIcon(): string { return 'human-proof'; }
  getState(): Record<string, unknown> { return { path: this.path }; }

  async setState(state: { path?: unknown }, result: ViewStateResult): Promise<void> {
    this.path = typeof state.path === 'string' ? state.path : '';
    await this.show();
    await super.setState(state, result);
  }

  async onClose(): Promise<void> {
    this.generation++;
    this.refreshPending = false;
    this.submitButton = undefined;
  }

  editsSaved(path: string): void {
    if (path === this.path && this.submitButton && !this.sending && this.manualMode()) {
      this.editedSinceProbe = true;
      if (this.previousConfirmed) this.submitButton.disabled = false;
    }
  }

  refresh(paths?: ReadonlySet<string>): void {
    if (paths && this.path && !paths.has(this.path)) return;
    if (!this.manualMode()) {
      this.submitButton?.remove();
      this.submitButton = undefined;
    }
    this.refreshPending = true;
    this.refreshWhenReady();
  }

  private refreshWhenReady(): void {
    if (!this.refreshPending || this.sending) return;
    const selection = this.contentEl.ownerDocument.getSelection();
    if (selection && !selection.isCollapsed && (this.contentEl.contains(selection.anchorNode)
      || this.contentEl.contains(selection.focusNode))) return;
    void this.show();
  }

  private async sendCheckpoint(path: string, status: HTMLElement): Promise<void> {
    if (!this.manualMode()) return;
    if (this.sending) throw new Error(t('checkpointSending'));
    const file = this.app.vault.getFileByPath(path);
    if (!file) throw new Error(t('invalidNotePath'));
    const generation = this.generation;
    this.sending = true;
    status.setText(t('checkpointSending'));
    let message = '';
    try {
      if (!await this.send(file)) message = t('checkpointNoChanges');
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    } finally {
      this.sending = false;
    }
    if (generation !== this.generation) return;
    if (this.path === path) this.path = file.path;
    await this.show(message);
  }

  private async show(message = ''): Promise<void> {
    const path = this.path, generation = ++this.generation;
    this.refreshPending = false;
    this.submitButton = undefined;
    this.contentEl.empty();
    const active = () => generation === this.generation;
    this.contentEl.createEl('h3', { text: path ? t('checkpointsTitle', { path }) : t('checkpoints') });
    const controls = path && this.manualMode() ? this.contentEl.createDiv({ cls: 'human-proof-replay-controls' }) : undefined;
    const summary = this.contentEl.createEl('p', { text: message, attr: { role: 'status' } });
    if (controls) {
      this.previousConfirmed = false;
      this.editedSinceProbe = false;
      const button = this.submitButton = controls.createEl('button', { text: t('submitCheckpoint'), attr: { type: 'button' } });
      button.disabled = true;
      void this.store.prepare(path).then(checkpoint => {
        if (!active() || this.submitButton !== button || this.sending) return;
        this.previousConfirmed = checkpoint !== 'waiting';
        if (checkpoint === 'waiting') {
          if (!message) summary.setText(t('checkpointWaitingForPrevious'));
        } else button.disabled = !checkpoint && !this.editedSinceProbe;
      }).catch(error => {
        if (active() && this.submitButton === button) summary.setText(error instanceof Error ? error.message : String(error));
      });
      button.addEventListener('click', () => {
        button.disabled = true;
        void this.sendCheckpoint(path, summary).catch(error => summary.setText(error instanceof Error ? error.message : String(error)));
      });
    }
    try {
      const entries = await this.store.list(path || undefined);
      if (!active()) return;
      if (!entries.length) {
        summary.setText(message || t(path ? 'noCheckpoints' : 'noVaultCheckpoints'));
        return;
      }
      const table = this.contentEl.createEl('table', { cls: 'human-proof-checkpoint-list' });
      const headings = table.createEl('thead').createEl('tr');
      for (const label of [t('checkpointColumn'), t('checkpointPeriodColumn'), t('checkpointProofColumn')]) {
        headings.createEl('th', { text: label, attr: { scope: 'col' } });
      }
      const body = table.createEl('tbody');
      const locale = getLocale();
      const dateFormat = new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short' });
      for (const { note, id, manifest, previousSubmission, bitcoin } of entries) {
        const row = body.createEl('tr');
        const label = row.createEl('td', { text: String(Number(id)) });
        if (!path) label.createDiv({ text: note });
        let period = '—';
        if (manifest) {
          const date = dateFormat.format(new Date(manifest.createdAt));
          period = previousSubmission ? t('checkpointPeriodSummary', { start: dateFormat.format(new Date(previousSubmission.createdAt)), date })
            : t(previousSubmission === null ? 'checkpointPeriodEnd' : 'checkpointFirstPeriodSummary', { date });
        }
        row.createEl('td', { text: period });
        const proof = row.createEl('td');
        if (!manifest) {
          proof.setText(t('checkpointUnreadable'));
        } else if (bitcoin) {
          proof.createDiv({ text: t('checkpointStateVerified') });
          if (manifest.previousBlockHash) {
            proof.createDiv().createEl('a', { text: t('checkpointAfterBlock'), href: `${bitcoinExplorer}/block/${manifest.previousBlockHash}`,
              attr: { target: '_blank', rel: 'noopener noreferrer' } });
          }
          proof.createEl('a', {
            text: t('checkpointBitcoinBlock', { height: bitcoin.height.toLocaleString(locale) }),
            href: `${bitcoinExplorer}/block/${bitcoin.hash}`,
            attr: { target: '_blank', rel: 'noopener noreferrer', title: t('checkpointViewBitcoinBlock') }
          });
          proof.createDiv({ text: t('checkpointAttestedDate', {
            date: new Date(bitcoin.time * 1000).toLocaleString(locale, { timeZoneName: 'short' })
          }) });
        } else {
          const issue = this.issue(note, id);
          proof.createDiv({ text: t(issue ? 'checkpointStateError' : 'checkpointStateReceived') });
          if (issue) proof.createDiv({ text: issue });
        }
      }
    } catch (error) {
      if (active()) summary.setText(error instanceof Error ? error.message : String(error));
    }
  }
}
