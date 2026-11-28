import { compareDoomed, type DoomedComparison } from './doomed';

const scope = self as unknown as {
  onmessage: (event: MessageEvent<{ text: string; finalText?: string }>) => void;
  postMessage: (result: DoomedComparison) => void;
};
let finalText = '';
scope.onmessage = ({ data }) => {
  if (data.finalText !== undefined) finalText = data.finalText;
  scope.postMessage(compareDoomed(data.text, finalText));
};
