import { makeCheckpoint, verifyCheckpoint, verifyCheckpointLink, type CheckpointManifest } from './checkpoints';
import { setLocale, type Locale } from './i18n';

export type ManifestRequest = ({ kind: 'prepare'; note: string; previousBlockHash: string | null } | { kind: 'verify'; manifest: CheckpointManifest }) & {
  journal: ArrayBuffer;
  previous: ArrayBuffer | null;
  locale: Locale;
};
export type ManifestResult = { bytes: ArrayBuffer | null } | { error: string };

const scope = self as unknown as {
  onmessage: (event: MessageEvent<ManifestRequest>) => void;
  postMessage: (result: ManifestResult, transfer?: ArrayBuffer[]) => void;
};

async function respond(data: ManifestRequest): Promise<void> {
  try {
    const { journal, previous, locale } = data;
    setLocale(locale);
    if (data.kind === 'verify') {
      const snapshot = await verifyCheckpoint(data.manifest, journal);
      await verifyCheckpointLink(data.manifest, previous, snapshot.journal);
      scope.postMessage({ bytes: null });
      return;
    }
    const bytes = await makeCheckpoint(data.note, journal, previous, data.previousBlockHash);
    scope.postMessage({ bytes }, bytes ? [bytes] : undefined);
  } catch (error) {
    scope.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
}

scope.onmessage = ({ data }) => { void respond(data); };
