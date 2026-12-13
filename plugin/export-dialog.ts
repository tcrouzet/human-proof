import { FuzzySuggestModal, Modal, Platform, type App, type TFile } from 'obsidian';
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

export function offerExport(app: App, filename: string, prepare: () => Promise<string>): void {
  const dialog = new Modal(app);
  dialog.setTitle(t('exportRecording'));
  dialog.contentEl.createEl('p', { text: t('exportContents') });
  const button = dialog.contentEl.createEl('button', { text: t('saveExportAs'), cls: 'mod-cta' });
  button.disabled = true;
  const status = dialog.contentEl.createDiv({ attr: { role: 'status' } });
  status.setText(t('preparingExport'));
  dialog.open();
  void prepare().then(contents => {
    if (!button.isConnected) return;
    const file = new File([contents], filename, { type: 'application/octet-stream' });
    const win = button.win;
    if (!Platform.isDesktopApp && !win.navigator.canShare?.({ files: [file] })) {
      status.setText(t('exportSaveUnavailable'));
      return;
    }
    status.empty();
    button.disabled = false;
    button.onclick = () => {
      if (Platform.isDesktopApp) {
        const url = URL.createObjectURL(file);
        const link = dialog.contentEl.createEl('a', { href: url, attr: { download: filename } });
        link.click();
        win.setTimeout(() => URL.revokeObjectURL(url), 1000);
        dialog.close();
        return;
      }
      button.disabled = true;
      void win.navigator.share({ files: [file] }).then(() => dialog.close()).catch(error => {
        button.disabled = false;
        if (error?.name !== 'AbortError') status.setText(String(error));
      });
    };
  }).catch(error => status.setText(error instanceof Error ? error.message : String(error)));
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
