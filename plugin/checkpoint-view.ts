import { addPanelClose } from './panel-close';
import { ItemView, type ViewStateResult, type WorkspaceLeaf } from 'obsidian';
import { bitcoinExplorer } from './bitcoin-proof';
import type { CheckpointStore } from './checkpoint-store';
import { getLocale, t } from './i18n';

export const checkpointViewType = 'human-proof-checkpoints';
export class CheckpointView extends ItemView {
  private path = '';
  private generation = 0;
  private refreshPending = false;

  constructor(leaf: WorkspaceLeaf, private readonly store: CheckpointStore,
    private readonly issue: (note: string, id: string) => string | undefined) {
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
  }

  refresh(paths?: ReadonlySet<string>): void {
    if (paths && this.path && !paths.has(this.path)) return;
    this.refreshPending = true;
    this.refreshWhenReady();
  }

  private refreshWhenReady(): void {
    if (!this.refreshPending) return;
    const selection = this.contentEl.ownerDocument.getSelection();
    if (selection && !selection.isCollapsed && (this.contentEl.contains(selection.anchorNode)
      || this.contentEl.contains(selection.focusNode))) return;
    void this.show();
  }

  private async show(): Promise<void> {
    const path = this.path, generation = ++this.generation;
    this.refreshPending = false;
    this.contentEl.empty();
    const active = () => generation === this.generation;
    this.contentEl.createEl('h3', { text: path ? t('checkpointsTitle', { path }) : t('checkpoints') });
    const summary = this.contentEl.createEl('p', { attr: { role: 'status' } });
    try {
      const entries = await this.store.list(path || undefined);
      if (!active()) return;
      if (!entries.length) {
        summary.setText(t(path ? 'noCheckpoints' : 'noVaultCheckpoints'));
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
