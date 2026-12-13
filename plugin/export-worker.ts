import { setLocale, t } from './i18n';
import { validateRecordingExport, type RecordingExport } from './recording-export';

async function validate(file: File | RecordingExport, locale: string): Promise<void> {
  try {
    setLocale(locale);
    const headers = new Map<string, string>();
    const result = await validateRecordingExport(file instanceof File ? await file.text() : file, async url => {
      const cached = headers.get(url);
      if (cached !== undefined) return cached;
      if (!navigator.onLine) throw new Error('offline');
      const response = await fetch(url, { credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(10000) });
      if (!response.ok) throw new Error(String(response.status));
      const text = await response.text();
      headers.set(url, text);
      return text;
    });
    self.postMessage({ result });
  } catch (error) {
    const unreadable = error instanceof SyntaxError || (error instanceof DOMException && error.name === 'InvalidCharacterError');
    self.postMessage({ error: unreadable ? t('invalidRecordingExport') : error instanceof Error ? error.message : String(error) });
  }
}

self.onmessage = ({ data }: MessageEvent<{ file: File | RecordingExport; locale: string }>) => { void validate(data.file, data.locale); };
