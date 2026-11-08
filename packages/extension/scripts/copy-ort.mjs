// Copies the ONNX runtime WASM files next to the extension so no CDN is needed (MV3 forbids remote code).
import { copyFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
// npm hoists to the repo root; fall back to a local node_modules.
const ortDir = [
  join(here, '..', '..', '..', 'node_modules', 'onnxruntime-web'),
  join(here, '..', 'node_modules', 'onnxruntime-web'),
].find((d) => existsSync(join(d, 'dist')));
if (!ortDir) throw new Error('onnxruntime-web not found; run npm install');
const out = join(here, '..', 'public', 'ort');
mkdirSync(out, { recursive: true });
for (const f of ['ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm']) {
  const src = join(ortDir, 'dist', f);
  if (!existsSync(src)) throw new Error(`Missing ${src}`);
  copyFileSync(src, join(out, f));
}
console.log('ONNX runtime files copied to public/ort');
