import { t } from './i18n';
import { Text, Transaction, type EditorSelection } from '@codemirror/state';
import { HistoryStore } from './history';
import { clipboardOrDeleteCode, encodeRows, eventCodes, plainLineBreaks, reconstructJournal, type Change, type JournalRow } from './journal';
export { reconstructJournal } from './journal';
export type InputAction = 'replacement' | 'paste' | 'cut' | 'delete' | 'unfocused';

interface Pending {
  record: JournalRow;
  snapshot?: Text;
  size: number;
}

interface Session {
  path: string;
  doc: Text;
  lastTime: number;
  pending: Pending[];
  queued: number;
  active: boolean;
}

interface PendingRename {
  from: string;
  to: string;
  folder: boolean;
  size: number;
}

export class Recorder {
  private sessions = new Map<string, Session>();
  private renames: PendingRename[] = [];
  private idleTimer?: number;
  private maximumTimer?: number;
  private writing: Promise<void> = Promise.resolve();
  private pendingBytes = 0;
  private stopped = false;
  error = '';
  transactions = 0;
  private timings: number[] = [];
  private timingIndex = 0;
  maximumMs = 0;

  constructor(readonly store: HistoryStore, private readonly changed: () => void,
    private readonly editsSaved?: (path: string) => void,
    private readonly timerWindow: Pick<Window, 'setTimeout' | 'clearTimeout'> = window) {}

  get pending(): number { return this.pendingBytes; }
  get p95Ms(): number {
    const values = [...this.timings].sort((a, b) => a - b);
    return values.length ? values[Math.min(values.length - 1, Math.floor(values.length * 0.95))] : 0;
  }

  private fail(error: unknown): void {
    if (this.error) return;
    this.error = error instanceof Error ? error.message : String(error);
    this.clearTimers();
    this.changed();
  }

  private clearTimers(): void {
    this.timerWindow.clearTimeout(this.idleTimer);
    this.timerWindow.clearTimeout(this.maximumTimer);
    this.idleTimer = this.maximumTimer = undefined;
  }

  private enqueue(session: Session, record: JournalRow, snapshot?: Text): void {
    const changes = record[0] === '+' ? record[3].length : Array.isArray(record[2])
      ? (record[2] as Change[]).reduce((sum, change) => sum + (typeof change[1] === 'string' ? change[1].length + change[2].length : 0), 0) : 0;
    const size = 256 + ((snapshot?.length ?? 0) + changes) * 2;
    this.reserve(size);
    session.pending.push({ record, snapshot, size });
    this.schedule();
  }

  private reserve(size: number): void {
    if (this.pendingBytes + size > 16 * 1024 * 1024) throw new Error(t('bufferFull'));
    this.pendingBytes += size;
  }

  private schedule(): void {
    this.timerWindow.clearTimeout(this.idleTimer);
    const flush = () => { void this.flush().catch(error => this.fail(error)); };
    this.idleTimer = this.timerWindow.setTimeout(flush, 500);
    this.maximumTimer ??= this.timerWindow.setTimeout(flush, 2000);
  }

  private delay(session: Session): number {
    const now = Math.round(performance.now());
    const delay = now - session.lastTime;
    session.lastTime = now;
    return delay;
  }

  private session(path: string, doc: Text): Session {
    let session = this.sessions.get(path);
    if (session) { session.active = true; return session; }
    session = {
      path, doc, lastTime: Math.round(performance.now()), pending: [], queued: 0, active: true
    };
    this.sessions.set(path, session);
    this.enqueue(session, [2, Date.now(), ''], doc);
    return session;
  }

  bind(path: string, doc: Text): void {
    if (this.error || this.stopped) return;
    try { this.session(path, doc); } catch (error) { this.fail(error); }
  }

  observe(path: string, transaction: Transaction, key?: string, action?: InputAction): void {
    if (this.error || this.stopped || !transaction.docChanged) return;
    const started = performance.now();
    try {
      const session = this.session(path, transaction.startState.doc);
      if (session.doc.eq(transaction.newDoc)) return;
      if (!session.doc.eq(transaction.startState.doc)) {
        this.enqueue(session, ['=', Date.now(), ''], transaction.startState.doc);
        session.lastTime = Math.round(performance.now());
      }
      const changes: Change[] = [];
      transaction.changes.iterChanges((from, to, _fromAfter, _toAfter, inserted) => {
        changes.push([from, transaction.startState.doc.sliceString(from, to), inserted.toString()]);
      });
      let userEvent = transaction.annotation(Transaction.userEvent);
      if (transaction.annotation(Transaction.remote)) userEvent = 'remote';
      else if (!userEvent || userEvent === 'input' || userEvent === 'input.type' || userEvent === 'delete') {
        if (action === 'replacement') userEvent = 'insertReplacementText';
        else if (action === 'unfocused' && userEvent !== 'delete') userEvent = plainLineBreaks(changes) ? 'input' : 'external.unfocused';
        else if (action === 'paste' && changes.some(change => change[2])) userEvent = 'input.paste';
        else if ((action === 'cut' || action === 'delete') && changes.every(([from, removed, added]) => !added
          && transaction.startState.selection.ranges.some(range => range.empty
            ? range.from === from || range.from === from + removed.length
            : range.from === from && range.to === from + removed.length))) {
          userEvent = action === 'cut' ? 'delete.cut' : 'delete';
        }
      }
      const delay = this.delay(session);
      const ranges = transaction.startState.selection.ranges;
      const singlePoint = key !== undefined && (key.length === 1 || (key.length === 2 && key.codePointAt(0)! > 0xffff));
      const keyboard = (userEvent === 'input.type' || (userEvent === 'input' && key === '\n')) && singlePoint && changes.length === ranges.length
        && changes.every(([from, deleted, inserted], index) => inserted === key && from === ranges[index].from && from + deleted.length === ranges[index].to);
      if (keyboard && changes.length === 1 && changes[0][1] === '') {
        this.enqueue(session, ['+', delay, changes[0][0], changes[0][2]]);
      } else {
        const code = keyboard ? 't' : userEvent === 'input.type' ? undefined
          : userEvent?.startsWith('input.type.compose.') ? 'i'
          : userEvent?.startsWith('input.complete.') ? 'a'
          : clipboardOrDeleteCode(userEvent) ?? (Object.prototype.hasOwnProperty.call(eventCodes, userEvent ?? '') ? eventCodes[userEvent!] : undefined);
        this.enqueue(session, code ? [code, delay, changes] : userEvent ? ['e', delay, changes, userEvent] : ['e', delay, changes]);
      }
      session.doc = transaction.newDoc;
      this.transactions++;
    } catch (error) { this.fail(error); }
    finally {
      const duration = performance.now() - started;
      this.timings[this.timingIndex++ % 512] = duration;
      this.maximumMs = Math.max(this.maximumMs, duration);
    }
  }

  copy(path: string, doc: Text, ranges: EditorSelection): void {
    if (this.error || this.stopped) return;
    try {
      const session = this.session(path, doc);
      if (!session.doc.eq(doc)) {
        this.enqueue(session, ['=', Date.now(), ''], doc);
        session.doc = doc;
        session.lastTime = Math.round(performance.now());
      }
      this.enqueue(session, ['c', this.delay(session), ranges.ranges.map(({ anchor, head }) => [anchor, head])]);
    } catch (error) { this.fail(error); }
  }

  flush(): Promise<void> {
    this.clearTimers();
    const renames = this.renames.splice(0);
    const batches = [...this.sessions].map(([path, session]) => {
      const batch = session.pending.slice(session.queued);
      session.queued += batch.length;
      return { path, session, batch };
    }).filter(({ batch }) => batch.length);
    const operation = this.writing.then(async () => {
      if (this.error) throw new Error(this.error);
      for (const rename of renames) {
        await this.store.rename(rename.from, rename.to, rename.folder);
        this.pendingBytes -= rename.size;
      }
      for (const { path, session, batch } of batches) {
        const rows: JournalRow[] = [];
        for (const { record, snapshot } of batch) {
          if (!snapshot) { rows.push(record); continue; }
          const wallTime = record[1];
          const snapshotText = snapshot.toString();
          if (record[0] === 2) {
            const existing = await this.store.read(path);
            if (existing !== null) {
              const previous = reconstructJournal(existing);
              if (previous.incompleteTail) throw new Error(t('incompleteJournal'));
              rows.push(previous.text === snapshotText ? ['@', wallTime, 1] : ['=', wallTime, snapshotText, 1]);
              continue;
            }
          }
          rows.push([record[0] === 2 ? 2 : '=', wallTime, snapshotText, 1]);
        }
        await this.store.append(path, encodeRows(rows));
        session.pending.splice(0, batch.length);
        session.queued -= batch.length;
        this.pendingBytes -= batch.reduce((sum, item) => sum + item.size, 0);
        if (!session.active && !session.pending.length && this.sessions.get(path) === session) this.sessions.delete(path);
        if (this.editsSaved && rows.some(([kind]) => kind !== 2 && kind !== 'c' && kind !== '@')) {
          this.editsSaved(session.path);
        }
      }
      this.changed();
    });
    this.writing = operation.catch(error => this.fail(error));
    return operation;
  }

  rename(from: string, to: string, folder = false): void {
    if (this.error || this.stopped || from === to) return;
    try {
      const size = 128 + (from.length + to.length) * 2;
      this.reserve(size);
      this.renames.push({ from, to, folder, size });
      for (const [path, session] of [...this.sessions]) {
        if (path !== from && !path.startsWith(from + '/')) continue;
        this.sessions.delete(path);
        session.path = to + path.slice(from.length);
        this.sessions.set(session.path, session);
      }
      this.schedule();
    } catch (error) { this.fail(error); }
  }

  forget(path: string): Promise<void> {
    const operation = this.flush();
    for (const current of this.sessions.keys()) {
      if (current === path || current.startsWith(path + '/')) this.sessions.delete(current);
    }
    return operation;
  }

  release(path: string): void {
    const session = this.sessions.get(path);
    if (!session) return;
    session.active = false;
    if (!session.pending.length) this.sessions.delete(path);
  }

  withDurableHistory<T>(read: () => Promise<T>): Promise<T> {
    const operation = this.flush().then(() => {
      if (this.error) throw new Error(this.error);
      return read();
    });
    this.writing = operation.then(() => {}, () => {});
    return operation;
  }

  restrict(allowed: (path: string) => boolean): void {
    for (const path of [...this.sessions.keys()]) if (!allowed(path)) this.release(path);
  }

  async close(): Promise<void> {
    this.stopped = true;
    await this.flush();
  }
}

