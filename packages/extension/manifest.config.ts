import { defineManifest } from '@crxjs/vite-plugin';

export default defineManifest({
  manifest_version: 3,
  name: 'Recall — your private reading memory',
  short_name: 'Recall',
  version: '0.1.0',
  description:
    'A private second brain for what you read online. Everything is stored and searched locally; ask questions and get cited answers.',
  minimum_chrome_version: '116',
  // Hard guarantee: the extension does not run in incognito windows at all.
  incognito: 'not_allowed',
  permissions: ['sidePanel', 'storage', 'tabs', 'scripting', 'offscreen'],
  // Same scope as the content script; also lets the side panel call the LLM API without CORS issues.
  host_permissions: ['http://*/*', 'https://*/*'],
  background: { service_worker: 'src/background/index.ts', type: 'module' },
  content_scripts: [
    {
      matches: ['http://*/*', 'https://*/*'],
      js: ['src/content/index.ts'],
      run_at: 'document_idle',
    },
  ],
  side_panel: { default_path: 'src/sidepanel/index.html' },
  action: { default_title: 'Open Recall' },
  icons: { '16': 'icons/icon16.png', '48': 'icons/icon48.png', '128': 'icons/icon128.png' },
  // 'wasm-unsafe-eval' lets the bundled ONNX runtime compile WebAssembly; no remote code is allowed.
  content_security_policy: {
    extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'",
  },
});
