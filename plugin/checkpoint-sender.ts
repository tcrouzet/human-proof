import { OpenTimestampsBrowserClient } from '@otskit/client/browser';
import { Notice, type TFile } from 'obsidian';
import { CheckpointStore } from './checkpoint-store';
import { checkPreviousBlock } from './bitcoin-client';
import { sha256 } from './checkpoints';
import { t } from './i18n';

export const maxTimestampIntervalMinutes = Math.floor(0x7fffffff / 60_000);
export function validTimestampInterval(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= maxTimestampIntervalMinutes;
}

export class CheckpointSender {
  private readonly client = new OpenTimestampsBrowserClient();
  private readonly pending = new Set<TFile>();
  private readonly sending = new Set<TFile>();
  private timer?: number;
  private running = false;
  private interval?: number;

  constructor(private readonly store: CheckpointStore,
    private readonly durable: <T>(work: () => Promise<T>) => Promise<T>,
    private readonly eligible: (file: TFile) => boolean,
    private readonly submitted: (file: TFile) => void) {}

  configure(minutes?: number): void {
    this.interval = minutes;
    window.clearTimeout(this.timer);
    this.timer = undefined;
    if (minutes === undefined) this.pending.clear();
    this.schedule();
  }

  enqueue(file: TFile): void {
    if (this.interval === undefined || !this.eligible(file)) return;
    this.pending.add(file);
    this.schedule();
  }

  async send(file: TFile, automatic = false): Promise<boolean> {
    if (this.sending.has(file)) throw new Error(t('checkpointSending'));
    this.sending.add(file);
    try {
      const path = file.path;
      const checkpoint = await this.durable(() => this.store.prepare(path));
      if (!checkpoint) return false;
      if (checkpoint === 'waiting') {
        if (!automatic) throw new Error(t('checkpointWaitingForPrevious'));
        if (this.interval !== undefined && this.eligible(file)) this.pending.add(file);
        return false;
      }
      if (!navigator.onLine) throw new Error(t('checkpointOffline'));
      if (checkpoint.previousProof) await checkPreviousBlock(checkpoint.previousProof);
      const digest = await sha256(checkpoint.bytes);
      if (automatic && (this.interval === undefined || !this.eligible(file))) return false;
      const receipt = await this.client.stamp(digest).catch(() => {
        throw new Error(t('checkpointSendFailed'));
      });
      const receiptPath = file.path;
      await this.durable(() => this.store.saveSubmission(receiptPath, checkpoint.id, checkpoint.bytes, digest, Uint8Array.from(receipt).buffer));
      this.submitted(file);
      return true;
    } finally {
      this.sending.delete(file);
    }
  }

  private schedule(): void {
    if (this.interval === undefined || this.timer !== undefined || this.running || !this.pending.size) return;
    this.timer = window.setTimeout(() => {
      this.timer = undefined;
      void this.run();
    }, this.interval * 60_000);
  }

  private async run(): Promise<void> {
    if (this.interval === undefined || !navigator.onLine) {
      this.schedule();
      return;
    }
    this.running = true;
    const files = [...this.pending];
    this.pending.clear();
    let failure: string | undefined;
    try {
      for (const file of files) {
        if (this.interval === undefined) break;
        if (!this.eligible(file)) continue;
        if (!navigator.onLine || this.sending.has(file)) {
          this.pending.add(file);
          continue;
        }
        try { await this.send(file, true); }
        catch (error) {
          if (this.interval !== undefined && this.eligible(file)) {
            this.pending.add(file);
            failure ??= t('automaticTimestampFailed', { path: file.path, error: error instanceof Error ? error.message : String(error) });
          }
        }
      }
    } finally {
      this.running = false;
      this.schedule();
    }
    if (failure && this.interval !== undefined) new Notice(failure);
  }
}
