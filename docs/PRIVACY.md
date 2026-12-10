# Privacy

Recall is built so that **your reading history never leaves your browser** except for the few
passages you explicitly ask a language model about. This document states exactly what is stored,
where, and what is never captured. If the code and this document disagree, that is a bug — please
file it.

## What is stored (all local)

| Data          | Where                                 | Contents                                                                                                                         |
| ------------- | ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Pages         | IndexedDB (`recall` → `pages`)        | URL, normalised URL, title, byline, domain, visit timestamps, content hash, **extracted article text**, word count, index status |
| Chunks        | IndexedDB (`chunks`)                  | ~450-token slices of the page text and their 384-dimension embedding vectors                                                     |
| Jobs          | IndexedDB (`jobs`)                    | Indexing work queue: job type, page id, status, attempt count, short error string                                                |
| Conversations | IndexedDB (`conversations`)           | Your questions, the answers, citations, and the agent trace (tool names, arguments, one-line summaries)                          |
| Settings      | `chrome.storage.local`                | Capture switches, dwell time, blocklist/allowlist, LLM provider, model, **your API key**                                         |
| Search index  | Memory of the offscreen document only | Rebuilt from IndexedDB on start; never written elsewhere                                                                         |

All of this is stored on your device in the browser profile. Recall has no server and no account.

## What is never captured

Enforced by a single gate (`decideCapture` in `packages/core/src/privacy.ts`) that every capture
passes through, in this order:

1. **Non-web pages** — only `http`/`https` URLs. `chrome://`, `chrome-extension://`, `file://`, `about:`, `view-source:` are refused.
2. **Incognito** — the manifest sets `"incognito": "not_allowed"`, so the extension does not run in incognito windows at all. The gate also refuses incognito tabs as a second layer.
3. **Paused** — when you press pause, auto-capture stops (manual "Save this page" still works).
4. **Your blocklist** — editable. The defaults cover email, password managers, banking/payments, health portals, government/ID sites and sign-in providers (see `DEFAULT_BLOCKED_DOMAINS`). Subdomains are included; look-alike suffixes (`notchase.com`) are not.
5. **Sensitive hostname patterns** — hosts containing `bank`/`banking`, `mychart`/patient-portal style names, or `login.`/`signin.`/`auth.`/`sso.`/`accounts.` subdomains are refused even if not on the list.
6. **Allowlist mode** (optional) — capture only the domains you list.

Additionally, for auto-capture the content script asks the service worker whether the URL is
allowed **before reading any page content**. On a blocked site nothing is extracted at all. Auto
capture also requires a minimum time on the page (default 20 s of _active_, visible, focused time)
and a minimum amount of real article text (default 150 words).

Form fields, cookies, passwords, browsing history from the browser's own history API, and page
HTML/scripts are never read or stored. Only the text that Mozilla Readability extracts as the main
article is kept.

## What leaves your device

| Destination                                                                            | When                                       | What                                                                                                                                                                                                                       |
| -------------------------------------------------------------------------------------- | ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Hugging Face (`huggingface.co`)                                                        | Once, the first time embeddings are needed | Downloads the open-source embedding model (`Xenova/all-MiniLM-L6-v2`, ~23 MB). Your data is not sent. The model is then cached by the browser.                                                                             |
| Your chosen LLM provider (Groq, OpenAI, or a custom URL such as a local Ollama server) | Only when you ask a question               | The question and the **retrieved passages** (at most 5 passages of about 1 100 characters per search, plus full text of a page _only_ if the agent calls `read_page`, truncated to 6 000 characters). **Your full history is never sent.** |

Embedding, chunking, indexing and search all run locally. If you use a local model server
(custom URL), nothing leaves your machine at all after the model download.

Open tabs: the agent can list the titles and URLs of your open tabs. It can read a tab's content
only after you approve a per-read confirmation dialog, and never for incognito tabs, non-web pages
or sensitive/blocked hosts. Open-tab content is sent to the LLM provider only as part of that answer.

## Your API key

Stored in `chrome.storage.local` (readable only by this extension). It is sent only to the provider
you selected, in the `Authorization` header. It is never logged, never included in error messages,
and **excluded from the JSON export**.

## Your controls

- **Pause** auto-capture, or turn it off entirely (it is **off by default**).
- **Delete a page**: removes the page, its chunks, its queued jobs and its entry in the search index.
- **Forget this site**: deletes everything captured from the domain (including subdomains) and adds it to the blocklist.
- **Delete everything**: clears pages, chunks, jobs and conversations, and empties the search index.
- **Export all data**: downloads pages and conversations as JSON (no API key, no embeddings).

Deleting a page does not rewrite old _conversations_ that cited it; delete the conversation too, or
use "Delete everything", if that matters to you.

## Permissions, and why

| Permission                              | Reason                                                                                                       |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `sidePanel`                             | The user interface                                                                                           |
| `storage`                               | Settings (including the API key)                                                                             |
| `tabs`                                  | Read the active tab's URL/title for "Save this page", and list open tabs for the agent                       |
| `scripting`                             | Inject the extraction script into a tab that was open before install                                         |
| `offscreen`                             | Run the embedding model and search index in a background document, since MV3 service workers are short-lived |
| Host access `http://*/*`, `https://*/*` | Same scope as the content script that extracts article text; also lets the side panel call your LLM provider |

There is no analytics, telemetry, advertising or crash reporting.
