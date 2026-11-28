import { analyzeWriting, type WritingAnalysis } from './analysis';
import { setLocale } from './i18n';

const scope = self as unknown as {
  onmessage: (event: MessageEvent<{ source: string; pauseThresholdMs: number; locale: string }>) => void;
  postMessage: (result: { stats: WritingAnalysis } | { error: string }) => void;
};
scope.onmessage = ({ data }) => {
  try { setLocale(data.locale); scope.postMessage({ stats: analyzeWriting(data.source, data.pauseThresholdMs) }); }
  catch (error) { scope.postMessage({ error: error instanceof Error ? error.message : String(error) }); }
};
