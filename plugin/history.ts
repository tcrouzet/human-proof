import { t } from './i18n';
export const historyRoot = '.humanproof';
export const checkpointRoot = `${historyRoot}/${historyRoot}/checkpoints`;

export interface HistoryIO {
  exists(path: string): Promise<boolean>;
  mkdir(path: string): Promise<void>;
  read(path: string): Promise<string>;
  append(path: string, text: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
}

export function containsControlCharacter(text: string): boolean {
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code <= 31 || code === 127) return true;
  }
  return false;
}

export function validVaultFolder(folder: unknown, configDir?: string): folder is string {
  return typeof folder === 'string' && !!folder && !folder.startsWith('/') && !folder.includes('\\')
    && !folder.split('/').some(part => !part || part === '.' || part === '..' || part === '.git' || part === '.trash')
    && (configDir === undefined || (folder !== configDir && !folder.startsWith(configDir + '/')))
    && !containsControlCharacter(folder);
}

export function journalPath(path: string, configDir: string): string {
  if (!validVaultFolder(path, configDir)) throw new Error(t('invalidNotePath'));
  return `${historyRoot}/${path.replace(/\.md$/i, '')}.jsonl`;
}

// Read directory entries only; each journal mirrors one note path.
export async function listRecordedNotes(io: Pick<import('obsidian').DataAdapter, 'list'>): Promise<Set<string>> {
  const notes = new Set<string>();
  const folders = [historyRoot];
  for (const folder of folders) {
    const entries = await io.list(folder);
    for (const child of entries.folders) {
      if (child !== historyRoot + '/' + historyRoot) folders.push(child);
    }
    for (const path of entries.files) {
      if (path.endsWith('.jsonl')) notes.add(path.slice(historyRoot.length + 1, -6) + '.md');
    }
  }
  return notes;
}

export class HistoryStore {
  readonly root = historyRoot;

  constructor(private readonly io: HistoryIO, private readonly configDir: string,
    private readonly markers?: { written(path: string): void; moved(from: string, to: string, folder: boolean): void }) {}

  private async mkdir(path: string): Promise<void> {
    let directory = '';
    for (const part of path.split('/')) {
      directory = directory ? directory + '/' + part : part;
      if (!(await this.io.exists(directory))) await this.io.mkdir(directory);
    }
  }

  async open(): Promise<void> {
    await this.mkdir(this.root);
  }

  async rename(from: string, to: string, folder: boolean): Promise<void> {
    if (!validVaultFolder(from, this.configDir) || !validVaultFolder(to, this.configDir)) throw new Error(t('invalidMovePath'));
    const paths = [
      [folder ? `${this.root}/${from}` : journalPath(from, this.configDir), folder ? `${this.root}/${to}` : journalPath(to, this.configDir)],
      [`${checkpointRoot}/${from}`, `${checkpointRoot}/${to}`]
    ];
    const existing = [];
    for (const [source, target] of paths) {
      if (source === target || !(await this.io.exists(source))) continue;
      if (await this.io.exists(target)) throw new Error(t('historyExists'));
      existing.push([source, target]);
    }
    const moved: string[][] = [];
    try {
      for (const [source, target] of existing) {
        await this.mkdir(target.slice(0, target.lastIndexOf('/')));
        await this.io.rename(source, target);
        moved.push([source, target]);
      }
    } catch (error) {
      for (const [source, target] of moved.reverse()) {
        if (!(await this.io.exists(source))) await this.io.rename(target, source);
      }
      throw error;
    }
    if (existing.some(([source]) => source === paths[0][0])) this.markers?.moved(from, to, folder);
  }

  async read(path: string): Promise<string | null> {
    const file = journalPath(path, this.configDir);
    return await this.io.exists(file) ? this.io.read(file) : null;
  }

  async append(path: string, text: string): Promise<void> {
    const file = journalPath(path, this.configDir);
    await this.mkdir(file.slice(0, file.lastIndexOf('/')));
    await this.io.append(file, text);
    this.markers?.written(path);
  }
}
