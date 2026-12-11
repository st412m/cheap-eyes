// Runs the user's regex off the main thread so a catastrophic pattern can be killed.
// With `files`: one answer for all of them. Without: one answer per message (a batch
// of lines), until terminated.
import { parentPort, workerData } from 'node:worker_threads';

const { pattern, flags, files } = workerData;
const re = new RegExp(pattern, flags);
const hitsOf = (texts) => {
  const out = [];
  for (let i = 0; i < texts.length; i++) if (re.test(texts[i])) out.push(i);
  return out;
};
if (files) parentPort.postMessage(files.map(hitsOf));
else parentPort.on('message', (texts) => parentPort.postMessage(hitsOf(texts)));
