import type { RecordingStep } from './recording/types';
import { t } from '../i18n';
import source from './doomed-worker.ts?worker';
import type { DoomedComparison } from './doomed';

export class DoomedWorker {
  private worker?: Worker;
  private url?: string;
  private failed = false;
  private result?: { resolve: (value: DoomedComparison) => void; reject: (error: Error) => void };

  compare(sequence: number, steps: readonly RecordingStep[]): Promise<DoomedComparison> {
    if (this.failed) return Promise.reject(new Error(t('doomedUnavailable')));
    return new Promise((resolve, reject) => {
      if (this.result) { reject(new Error(t('comparisonBusy'))); return; }
      this.result = { resolve, reject };
      try {
        if (!this.worker) {
          this.url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
          const worker = this.worker = new Worker(this.url);
          worker.onmessage = (event: MessageEvent<DoomedComparison>) => {
            if (this.worker !== worker) return;
            this.revokeUrl();
            const result = this.result;
            this.result = undefined;
            result?.resolve(event.data);
          };
          worker.onerror = event => { event.preventDefault(); if (this.worker === worker) this.fail(); };
          worker.onmessageerror = () => { if (this.worker === worker) this.fail(); };
          worker.postMessage({ sequence, steps });
        } else this.worker.postMessage({ sequence });
      } catch { this.fail(); }
    });
  }

  private revokeUrl(): void {
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = undefined;
  }

  private fail(): void {
    this.dispose();
    this.failed = true;
  }

  dispose(): void {
    this.worker?.terminate();
    this.worker = undefined;
    this.revokeUrl();
    const result = this.result;
    this.result = undefined;
    result?.reject(new Error(t('comparisonInterrupted')));
    this.failed = false;
  }
}
