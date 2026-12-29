// Downloads the GTZAN rhythm excerpts and Beat This! ONNX files used by the beat evaluation.
// Everything goes under models-local/ (gitignored); no audio or models are committed.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const root = path.resolve(import.meta.dirname, '..');
const local = path.join(root, 'models-local');
const tracks = JSON.parse(readFileSync(path.join(import.meta.dirname, 'beat-eval-tracks.json'), 'utf8'));
const REVISION = '813eff2f8a91c564783f6194b062ade2b46a3ed6';

const models = [
  {
    path: 'final0-v2.onnx',
    url: `https://huggingface.co/ashudesai/songbird-models/resolve/${REVISION}/final0-v2.onnx`,
    bytes: 83106058,
    sha256: 'b2ec76f2b1e7499b5db0dee58a22bdca50c9164c0d2c179295d93b7926d5b18f',
  },
  {
    path: 'final0.onnx',
    url: `https://huggingface.co/ashudesai/songbird-models/resolve/${REVISION}/final0.onnx`,
    bytes: 83008114,
    sha256: 'd9d35ead7333768a6442aa59500a5ecfce9d7e7e6576fc1c3bb478e39b8eb69f',
  },
  {
    path: 'small0-v2.onnx',
    url: `https://huggingface.co/ashudesai/songbird-models/resolve/${REVISION}/small0-v2.onnx`,
    bytes: 10499000,
    sha256: '1138c0f1ff13b392accc703819fc85044a2a3cfe5bfc5b68a42ef6287e546354',
  },
];

async function fetchTo(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Could not download ${url} (${response.status})`);
  return new Uint8Array(await response.arrayBuffer());
}

for (const model of models) {
  const full = path.join(local, model.path);
  if (existsSync(full)) {
    const data = readFileSync(full);
    if (data.length === model.bytes && createHash('sha256').update(data).digest('hex') === model.sha256) continue;
    console.log(`Replacing ${model.path}`);
  }
  mkdirSync(path.dirname(full), { recursive: true });
  console.log(`Downloading ${model.path} (${(model.bytes / 1e6).toFixed(1)} MB)`);
  const data = await fetchTo(model.url);
  if (data.byteLength !== model.bytes) throw new Error(`${model.path}: got ${data.byteLength} bytes, expected ${model.bytes}`);
  if (createHash('sha256').update(data).digest('hex') !== model.sha256) throw new Error(`${model.path}: hash mismatch`);
  writeFileSync(full, data);
}

for (const track of tracks) {
  const full = path.join(local, 'audio', `${track.id}.wav`);
  if (existsSync(full) && readFileSync(full).length > 44) continue;
  mkdirSync(path.dirname(full), { recursive: true });
  console.log(`Downloading audio ${track.id}`);
  writeFileSync(full, await fetchTo(track.audio));
}
for (const track of tracks) {
  const fullJams = path.join(local, 'annotations', 'gtzan-jams', `${track.id}.wav.jams`);
  if (existsSync(fullJams) && readFileSync(fullJams).length > 2) continue;
  mkdirSync(path.dirname(fullJams), { recursive: true });
  console.log(`Downloading annotation ${track.id}`);
  writeFileSync(fullJams, await fetchTo(track.jams));
}
console.log(`Evaluation data is in ${local}`);
