import { setLocale } from './i18n';
import { validateRecordingExport } from './recording-export';

async function validate(file: File, locale: string): Promise<void> {
  try {
    setLocale(locale);
    const headers = new Map<string, string>();
    const result = await validateRecordingExport(await file.text(), async url => {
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
  } catch (error) { self.postMessage({ error: error instanceof Error ? error.message : String(error) }); }
}

self.onmessage = ({ data }: MessageEvent<{ file: File; locale: string }>) => { void validate(data.file, data.locale); };
