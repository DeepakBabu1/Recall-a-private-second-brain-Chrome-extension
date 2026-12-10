// Builds the extension and zips dist/ into release/ (what you upload to the Chrome Web Store).
import { execSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
const root = resolve(import.meta.dirname, '..');
const { version } = JSON.parse(readFileSync(resolve(root, 'packages/extension/dist/manifest.json'), 'utf8'));
mkdirSync(resolve(root, 'release'), { recursive: true });
const out = resolve(root, 'release', `recall-v${version}.zip`);
if (existsSync(out)) rmSync(out);
const dist = resolve(root, 'packages/extension/dist');
if (process.platform === 'win32') {
  execSync(`powershell -NoProfile -Command "Compress-Archive -Path '${dist}/*' -DestinationPath '${out}' -Force"`, { stdio: 'inherit' });
} else {
  execSync(`cd "${dist}" && zip -r "${out}" .`, { stdio: 'inherit' });
}
console.log('wrote', out);
