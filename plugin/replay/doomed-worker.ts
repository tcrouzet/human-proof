import { DoomedHistory } from './doomed-history';
import type { DoomedComparison } from './doomed';
import type { RecordingStep } from './recording/types';

const scope = self as unknown as {
  onmessage: (event: MessageEvent<{ sequence: number; steps?: RecordingStep[] }>) => void;
  postMessage: (result: DoomedComparison) => void;
};
let history: DoomedHistory;
scope.onmessage = ({ data }) => {
  if (data.steps) history = new DoomedHistory(data.steps);
  scope.postMessage({ status: 'ready', ranges: history.at(data.sequence) });
};
