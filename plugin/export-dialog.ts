import { FuzzySuggestModal, Modal, Notice, Platform, type App, type TFile } from 'obsidian';
import { t } from './i18n';

export class RecordedNotePicker extends FuzzySuggestModal<TFile> {
  constructor(app: App, private readonly notes: TFile[], private readonly select: (file: TFile) => void) {
    super(app);
    this.setPlaceholder(t('chooseRecording'));
  }
  getItems(): TFile[] { return this.notes; }
  getItemText(file: TFile): string { return file.path; }
  onChooseItem(file: TFile): void { this.select(file); }
}

export async function saveRecordingFile(app: App, file: File): Promise<void> {
  const doc = activeDocument;
  if (Platform.isDesktopApp) {
    const url = URL.createObjectURL(file);
    const link = doc.body.createEl('a', { href: url, attr: { download: file.name } });
    try {
      link.click();
    } finally {
      link.remove();
      doc.body.win.setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
    return;
  }
  const navigator = doc.body.win.navigator;
  const data = { files: [file] };
  if (!navigator.canShare?.(data)) throw new Error(t('exportSaveUnavailable'));
  const share = async () => {
    try {
      await navigator.share(data);
    } catch (error) {
      if (!(error instanceof Error && error.name === 'AbortError')) throw error;
    }
  };
  if (navigator.userActivation?.isActive) return share();
  // Opening the system share sheet requires a fresh tap after a long export.
  const dialog = new Modal(app);
  dialog.setTitle(t('exportRecording'));
  const button = dialog.contentEl.createEl('button', { text: t('saveExportAs'), cls: 'mod-cta' });
  button.onclick = () => {
    void share().catch(error => new Notice(String(error)));
    dialog.close();
  };
  dialog.open();
}

export class RecordingFilePicker {
  private input?: HTMLInputElement;

  constructor(private readonly show: (file: File) => Promise<void>) {}

  open(doc: Document): void {
    this.close();
    const input = this.input = doc.body.createEl('input', {
      type: 'file', attr: { accept: '.humanproof,.json', hidden: '' }
    });
    input.oncancel = () => this.close();
    input.onchange = () => {
      const file = input.files?.[0];
      this.close();
      if (file) void this.show(file).catch(error => new Notice(String(error)));
    };
    try {
      if (typeof input.showPicker === 'function') input.showPicker();
      else input.click();
    } catch (error) {
      this.close();
      new Notice(t('proofPickerFailed', { message: error instanceof Error ? error.message : String(error) }));
    }
  }

  close(): void {
    if (!this.input) return;
    this.input.onchange = this.input.oncancel = null;
    this.input.remove();
    this.input = undefined;
  }
}
