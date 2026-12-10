# Install and run Recall in a real browser

Works in Chrome, Edge, Brave and other Chromium browsers (version 116 or newer). Not Firefox or Safari
(the extension uses Chrome's side-panel and offscreen-document APIs).

## Option A: install the prebuilt zip (no Node needed)

1. Get `release/recall-v0.1.0.zip` (built by `npm run package`).
2. Unzip it to a **permanent** folder, e.g. `C:\Recall` (Chrome reads from it every time; deleting it removes the extension).
3. Open `chrome://extensions` (Edge: `edge://extensions`).
4. Turn on **Developer mode** (top right).
5. Click **Load unpacked** and choose the unzipped folder (the one containing `manifest.json`).
6. Click the puzzle-piece icon and **pin** Recall. Click its icon to open the side panel.

## Option B: build from source

```bash
npm install
npm run build        # output: packages/extension/dist
```

Then do steps 3–6 above, choosing `packages/extension/dist`.

## First-time setup (2 minutes)

1. **Settings → Language model**: choose **Groq**, paste your API key, model `openai/gpt-oss-120b`, **Save**.
   Get a free key at https://console.groq.com. The key stays in your browser and is sent only to Groq.
   (Or choose **Custom** and use a local server such as Ollama at `http://localhost:11434/v1` for fully offline use.)
2. **Library → Load demo data** to index 19 sample articles. The first run downloads a 23 MB embedding
   model once (needs internet), then it is cached.
3. Wait until the Library header shows `19 pages · ~70 chunks indexed`.

## Using it every day

- Open any article and click **Library → Save this page**.
- Or turn on **auto-capture** in Settings (off by default). It saves a page only after about 20 seconds of real reading
  and never captures banking, email, health, login, or incognito pages.
- **Search** tab: instant hybrid (keyword + meaning) search with filters.
- **Ask** tab: ask a question; the answer has numbered citations that link to the pages.
- **Settings → Your data**: pause, forget a site, export, or delete everything.

## Troubleshooting

| Symptom | Fix |
|---|---|
| "Rate limit reached" / answers are slow | Free Groq keys allow 8 000 tokens per minute. Wait ~1 minute between questions. |
| "The API key was rejected" | Re-paste the key in Settings; check it at console.groq.com. |
| Library says "embedding model error" | First run needs internet to download the model from huggingface.co; retry once online. |
| Side panel does not open | Update Chrome to 116+; click the pinned icon. |
| Nothing is captured automatically | Auto-capture is off by default: enable it in Settings; some sites are always blocked for privacy. |
| Extension disappeared after moving a folder | Chrome loads unpacked extensions from where they were; load it again from the new location. |

## Publishing to the Chrome Web Store (optional, needs your account)

I cannot do this step for you: it needs your own developer account and a one-time US$5 registration fee.

1. Register at https://chrome.google.com/webstore/devconsole.
2. **New item** → upload `release/recall-v0.1.0.zip`.
3. Fill the listing: description, 1280x800 screenshots (take them from the side panel with the demo data),
   category *Productivity*, and the **privacy policy URL**. Host `docs/PRIVACY.md` publicly, for example on GitHub Pages or a public repo.
4. Under **Privacy practices**, declare: stores page text locally; sends retrieved passages to a user-chosen LLM provider; no analytics.
   Justify the host permission as "needed to read article text on pages the user chooses to save".
5. Submit for review (usually a few days; broad host permissions can slow it).

Before submitting, shrink the package: the unused ~27 MB `ort-wasm-simd-threaded.asyncify` file can be dropped.
