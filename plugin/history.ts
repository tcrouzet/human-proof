import { t } from './i18n';
export const historyRoot = '.humanproof';

export interface HistoryIO {
  exists(path: string): Promise<boolean>;
  mkdir(path: string): Promise<void>;
  read(path: string): Promise<string>;
  append(path: string, text: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
}

export function validVaultFolder(folder: unknown, configDir = '.obsidian'): folder is string {
  return typeof folder === 'string' && !!folder && !folder.startsWith('/') && !folder.includes('\\')
    && !folder.split('/').some(part => !part || part === '.' || part === '..' || part === '.git' || part === '.trash')
    && folder !== configDir && !folder.startsWith(configDir + '/')
    && !/[\u0000-\u001f\u007f]/.test(folder);
}

export class HistoryStore {
  readonly root = historyRoot;

  constructor(private readonly io: HistoryIO) {}

  private journal(path: string): string {
    if (!validVaultFolder(path)) throw new Error(t('invalidNotePath'));
    return `${this.root}/${path.replace(/\.md$/i, '')}.jsonl`;
  }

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
    if (!validVaultFolder(from) || !validVaultFolder(to)) throw new Error(t('invalidMovePath'));
    const source = folder ? `${this.root}/${from}` : this.journal(from);
    const target = folder ? `${this.root}/${to}` : this.journal(to);
    if (source === target || !(await this.io.exists(source))) return;
    if (await this.io.exists(target)) throw new Error(t('historyExists'));
    await this.mkdir(target.slice(0, target.lastIndexOf('/')));
    await this.io.rename(source, target);
  }

  async read(path: string): Promise<string | null> {
    const file = this.journal(path);
    return await this.io.exists(file) ? this.io.read(file) : null;
  }

  async append(path: string, text: string): Promise<void> {
    const file = this.journal(path);
    await this.mkdir(file.slice(0, file.lastIndexOf('/')));
    await this.io.append(file, text);
  }
}
