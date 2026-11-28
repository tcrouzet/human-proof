import { reconstructJournal, type Change } from '../journal';
import { createResumeStep } from './recording/engine';
import { RECORDING_FORMAT, RECORDING_FORMAT_VERSION, type RecordingFile, type RecordingStep } from './recording/types';

export function replayRecording(source: string): { recording: RecordingFile; delays: number[]; incompleteTail: boolean } {
  let initialText = '', pendingDelay = 0;
  const steps: RecordingStep[] = [], delays: number[] = [];
  const edit = (changes: Change[], delay: number) => {
    let offset = 0;
    steps.push({ sequence: steps.length + 1, kind: 'edit', changes: changes.map(([position, deletedText, insertedText]) => {
      const fromAfter = position + offset;
      offset += insertedText.length - deletedText.length;
      return { fromBefore: position, toBefore: position + deletedText.length, fromAfter, toAfter: fromAfter + insertedText.length, deletedText, insertedText };
    }) });
    delays.push(pendingDelay + delay);
    pendingDelay = 0;
  };
  const result = reconstructJournal(source, (row, before) => {
    if (row[0] === 2) initialText = row[2];
    else if (row[0] === '@' || row[0] === '=') {
      pendingDelay = 0;
      if (row[0] === '=') {
        const step = createResumeStep(before.toString(), row[2], steps.length + 1);
        if (step) { steps.push(step); delays.push(0); }
      }
    } else if (row[0] === 'c') pendingDelay += row[1];
    else if (row[0] === '+') {
      let position = row[2], index = 0;
      for (const character of row[3]) {
        edit([[position, '', character]], index === 0 ? row[1] : row[4]![index - 1]);
        position += character.length;
        index++;
      }
    } else edit(row[2], row[1]);
  });
  return { recording: { format: RECORDING_FORMAT, formatVersion: RECORDING_FORMAT_VERSION, initialText, steps }, delays, incompleteTail: result.incompleteTail };
}
