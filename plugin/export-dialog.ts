import { FuzzySuggestModal, Modal, type App, type TFile } from 'obsidian';
import { getLocale, t } from './i18n';
import type { CheckedRecording } from './recording-export';
import workerSource from './export-worker.ts?worker';

export class RecordedNotePicker extends FuzzySuggestModal<TFile> {
  constructor(app: App, private readonly notes: TFile[], private readonly select: (file: TFile) => void) {
    super(app);
    this.setPlaceholder(t('chooseRecording'));
  }
  getItems(): TFile[] { return this.notes; }
  getItemText(file: TFile): string { return file.path; }
  onChooseItem(file: TFile): void { this.select(file); }
}

export function offerExport(app: App, save: () => Promise<void>): void {
  const dialog = new Modal(app);
  dialog.setTitle(t('exportRecording'));
  dialog.contentEl.createEl('p', { text: t('exportContents') });
  const button = dialog.contentEl.createEl('button', { text: t('exportRecording'), cls: 'mod-cta' });
  const status = dialog.contentEl.createDiv({ attr: { role: 'status' } });
  button.onclick = () => {
    button.disabled = true;
    void save().then(() => dialog.close()).catch(error => {
      button.disabled = false;
      status.setText(error instanceof Error ? error.message : String(error));
    });
  };
  dialog.open();
}

export class ValidateRecordingDialog extends Modal {
  private worker?: Worker;
  private url?: string;

  constructor(app: App, private readonly show: (result: CheckedRecording) => Promise<void>) { super(app); }

  onOpen(): void {
    this.setTitle(t('validateRecording'));
    const input = this.contentEl.createEl('input', { type: 'file', attr: { accept: '.humanproof,.json', 'aria-label': t('validateRecording') } });
    const status = this.contentEl.createEl('p', { attr: { role: 'status' } });
    const fail = (message: string) => {
      this.stop();
      status.setText(t('exportValidationFailed', { message }));
      input.disabled = false;
      input.value = '';
    };
    input.onchange = () => {
      const file = input.files?.[0];
      if (!file) return;
      input.disabled = true;
      status.setText(t('validatingExport'));
      try {
        this.url = URL.createObjectURL(new Blob([workerSource], { type: 'text/javascript' }));
        const worker = this.worker = new Worker(this.url);
        worker.onerror = event => { event.preventDefault(); fail(event.message || t('invalidRecordingExport')); };
        worker.onmessageerror = () => fail(t('invalidRecordingExport'));
        worker.onmessage = ({ data }: MessageEvent<{ result: CheckedRecording } | { error: string }>) => {
          if (worker !== this.worker) return;
          if ('error' in data) { fail(data.error); return; }
          this.stop();
          void this.show(data.result).then(() => this.close()).catch(error => fail(String(error)));
        };
        worker.postMessage({ file, locale: getLocale() });
      } catch (error) { fail(String(error)); }
    };
  }

  private stop(): void {
    this.worker?.terminate();
    this.worker = undefined;
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = undefined;
  }

  onClose(): void { this.stop(); }
}
