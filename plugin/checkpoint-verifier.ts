import type { Vault } from 'obsidian';
import { checkBitcoinReceipt } from './bitcoin-proof';
import type { CheckpointStore } from './checkpoint-store';
import { sha256 } from './checkpoints';

const firstCheckDelay = 20_000;
const retryDelay = 30 * 60_000;

export class CheckpointVerifier {
  private readonly issues = new Map<string, string>();
  private timer?: number;
  private scheduledAt = Infinity;
  private running = false;
  private requested = false;
  private closed = false;

  constructor(private readonly store: CheckpointStore, private readonly vault: Vault,
    private readonly durable: <T>(work: () => Promise<T>) => Promise<T>,
    private readonly refresh: (paths: ReadonlySet<string>) => void) {}

  issue(note: string, id: string): string | undefined {
    return this.issues.get(`${note}/${id}`);
  }

  request(delay = firstCheckDelay): void {
    if (this.closed) return;
    if (this.running) {
      this.requested = true;
      return;
    }
    const scheduledAt = Date.now() + delay;
    if (this.scheduledAt <= scheduledAt) return;
    window.clearTimeout(this.timer);
    this.scheduledAt = scheduledAt;
    this.timer = window.setTimeout(() => {
      this.scheduledAt = Infinity;
      this.timer = undefined;
      void this.run();
    }, delay);
  }

  close(): void {
    this.closed = true;
    window.clearTimeout(this.timer);
  }

  private async run(): Promise<void> {
    this.running = true;
    this.requested = false;
    const changed = new Set<string>();
    let retry = false;
    try {
      if (!navigator.onLine) { retry = true; return; }
      for (const { note, id, manifest, bitcoin } of await this.store.list()) {
        if (this.closed) return;
        if (!manifest || bitcoin) continue;
        const file = this.vault.getFileByPath(note);
        const path = () => file?.path ?? note;
        const key = `${note}/${id}`;
        try {
          const { bytes, receipt } = await this.durable(async () => {
            const current = path();
            return { bytes: (await this.store.read(current, id)).bytes,
              receipt: await this.store.readReceipt(current, id) };
          });
          if (this.closed) return;
          const digest = await sha256(bytes);
          const block = await checkBitcoinReceipt(receipt, digest);
          if (this.closed) return;
          const resolved = block && await this.durable(async () => {
            if (this.closed) return false;
            const current = path();
            await this.store.verify(current, id);
            if (this.closed) return false;
            await this.store.saveBitcoinReceipt(current, id, digest, block);
            return true;
          });
          if (resolved) changed.add(path());
          else retry = true;
          if (this.issues.delete(key)) changed.add(path());
        } catch (error) {
          retry = true;
          const issue = error instanceof Error ? error.message : String(error);
          if (this.issues.get(key) !== issue) changed.add(path());
          this.issues.set(key, issue);
        }
      }
    } catch (error) {
      retry = true;
      console.error('Human Proof', error);
    } finally {
      this.running = false;
      if (!this.closed && changed.size) this.refresh(changed);
      if (this.requested) this.request();
      else if (retry) this.request(retryDelay);
    }
  }
}
