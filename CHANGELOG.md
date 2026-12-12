# Changelog

## 0.4.0 (unreleased)

- **HTTP: 413 that arrives.** The server reads the request body itself (at most 1 MiB,
  after the token and `Host`/`Origin` checks) and hands it to the SDK parsed. A larger
  body is read and discarded within 4 MiB / 5 s and answered 413 with
  `Connection: close`, so the client gets the 413 instead of a connection reset (seen
  on Windows); a `Content-Length` over 5 MiB is refused at once. A body that is not
  valid JSON gets 400 with a JSON-RPC parse error. The body of a refused request (404,
  401, 403) is still never read.
- **HTTP: error answers are logged.** One line per answer with status 400 or above,
  from the server or the SDK: method, status, reason, JSON-RPC method,
  `MCP-Protocol-Version`. 404s stay silent (scanner traffic). Never the token, the path
  or the body. See [troubleshooting](docs/troubleshooting.md#http-error-lines-in-the-log).
- **Price cap notice.** `max_price_usd_per_mtok` stays without a default. While it is not
  set, `eyes_stats` and the end of `cheap-eyes init` show a `price cap: not set` line
  (what runs without one and how to set it in this setup), and every `eyes_run` header
  whose requests carry no `max_price` shows `no price cap set`. Picked models keep the
  built-in in $1 / out $4. See
  [without a price cap](docs/configuration.md#without-a-price-cap).
- **Privacy policy.** [PRIVACY.md](PRIVACY.md): what goes to OpenRouter and to the pages
  you name, how Zero Data Retention is requested, the sign-in, what is kept locally and
  for how long. Linked from the README, the Home Assistant app and the extension
  manifest (`privacy_policies`, with OpenRouter's policy).
- **Large plain text files.** A local plain text file (no UTF-16 BOM) is read as a
  stream, line by line, and `grep`, `time` and `#L` ranges are applied while it is
  read: only the kept lines are held, and a range stops the reading after its last
  line. New setting `max_scan_bytes` (default 1 GiB; `cheap-eyes set`,
  `CHEAP_EYES_MAX_SCAN_BYTES`, the Home Assistant option `max_scan_bytes`) caps the file,
  checked by its size before it is read. A log far larger than `max_job_bytes` now
  passes when a filter narrows it. Lines, line numbers, masking and (with
  `text_charset_fallback` off) charset are those of 0.3 for the same file. UTF-16 text and documents are read whole, as before.
- **Charset fallback for plain text.** Plain text whose first 64 KiB are not valid UTF-8
  (and that has no BOM) is decoded with the new setting `text_charset_fallback`
  (default `windows-1251`; any WHATWG label; `off` switches it off; `cheap-eyes set`,
  `CHEAP_EYES_TEXT_CHARSET_FALLBACK`, the Home Assistant option of the same name). In
  0.3 such text became `�`. A text that starts as valid UTF-8 and has bad bytes later
  stays UTF-8 with `�`. The charset used is in `check.json` and the source index
  (`encoding`, `encoding_note`), and the `eyes_run` header shows a `charset:` line when
  it is not UTF-8 by default. An unknown label is a settings error. See
  [charset of plain text](docs/configuration.md#charset-of-plain-text).
- **URLs served as plain text are streamed.** A body of type `text/plain`,
  `text/markdown`, `text/csv`, `text/tab-separated-values`, `text/x-log`,
  `application/json` or `application/x-ndjson` whose content is plain text goes
  through the same line pipeline as a file: `grep`, `time` and masking while it
  arrives, capped by `max_scan_bytes` instead of `max_url_bytes`. For it
  `url_timeout_s` limits the wait for the headers and each gap between chunks
  (`URL stalled: no data for N s`), not the whole download. Its charset comes from
  `Content-Type`, otherwise from the fallback check. `text/tab-separated-values`,
  `text/x-log` and `application/x-ndjson` are newly accepted. Pages, documents and
  UTF-16 text keep the whole-body path (`max_url_bytes`, total timeout).
- **Size refusals name the limit.** `file over max_scan_bytes`, `kept text after filters
  over max_job_bytes`, `document over max_doc_bytes (raw size, images included)`,
  `text extracted from the document over max_file_bytes`; each says which setting to
  raise, and the first two that `grep`, `time` and `#L` narrow the input. A job stops
  reading as soon as its kept lines pass `max_job_bytes`. See
  [troubleshooting](docs/troubleshooting.md#a-file-or-a-job-is-refused-as-too-large).
- **Collapse repeats.** New `eyes_run` argument `collapse` (default `false`): a run of
  consecutive kept lines that are equal once digits, hex runs, UUIDs and timestamps are
  normalised is sent once, followed by `… repeated N more times (lines A–B)`. Applied
  after masking and the filters; refs keep the file's line numbers, and a quote of a
  folded line is checked against the run's first line. The header shows
  `collapse: N lines folded into M`; `check.json` has `filters.collapse` and per file
  `lines_folded` / `runs_folded`. See [collapse](docs/tools.md#collapse).
- **Cost estimate and confirm.** `dry_run` shows the kept bytes, the estimated input
  tokens, the chunks and the cost for the chosen model from its ZDR prices (within the
  price cap) as low / expected / high: low is the input at the cheapest prompt price,
  expected the input and `max_completion_tokens` at the mean prices plus the mean
  request price, high what the daily budget reserves; `check.json` has it under
  `estimate` with the method. New setting `confirm_over_usd` (default $0.25;
  `null`/`off` switches it off; `cheap-eyes set`, `CHEAP_EYES_CONFIRM_OVER_USD`, the
  Home Assistant option of the same name): a job whose expected cost is over it is
  refused before any model call with the estimate and the retry, the same arguments
  plus the new argument `confirm: true`. `confirm` does not lift `daily_budget_usd`.
  `cheap-eyes bench` is not affected (it has `--max-usd`). See [cost estimate and confirm](docs/tools.md#cost-estimate-and-confirm).
- **Refusals that say what to do.** `kept text after filters over max_job_bytes` also
  suggests `collapse: true`. A server reached over HTTP, given a path it does not have
  (or a Windows path on another system), says the file is probably on the client's
  machine and points to the [local install](README.md#local-install); a path outside its
  read roots gets the same advice as a possibility. A stdio server keeps its wording.
- **Sign-in from the chat.** A local (stdio) server without an OpenRouter key no longer
  refuses the first `eyes_run` or `eyes_stats`: it starts the OpenRouter PKCE sign-in
  with a loopback listener and answers at once with the link for the assistant to
  show, what happens (OpenRouter creates a key labelled `cheap-eyes` for this computer)
  and "after signing in, ask again". The listener lives 10 minutes, accepts the one
  matching answer, exchanges the code and stores the key in
  `<state dir>/openrouter-key` (mode 0600, as the HTTP token), then closes; a call while
  it waits gets the same link, a call after it a new one; it does not keep the server
  running after its client goes. When OpenRouter refuses the stored key (HTTP 401),
  `eyes_run` and `eyes_stats` say so and give a new link. `CHEAP_EYES_OPENROUTER_KEY`
  wins over the stored key; `eyes_stats` (`key source:`) and `check-config` (`openrouter
  key:`) say which is in use, never the key. HTTP servers never sign in: their key is
  the operator's. See [sign-in from the chat](docs/installation.md#sign-in-from-the-chat).
- **`cheap-eyes login` / `cheap-eyes logout`.** `login` runs the same sign-in from a
  terminal (prints the link, opens the browser, warns about a key without a spending
  limit; `--no-browser` prints the link without the loopback answer and takes the pasted
  code, as `init --no-browser`); `logout` deletes the stored key and prints where to
  revoke it on openrouter.ai, where it stays valid until revoked.
- **Claude Desktop extension.** The key field is optional (empty: sign in from the
  chat). New optional fields **Price cap: input / output** (USD per 1M tokens), passed
  as the new variables `CHEAP_EYES_MAX_PRICE_IN` / `CHEAP_EYES_MAX_PRICE_OUT`
  (`max_price_usd_per_mtok`; both or neither, one alone is a settings error); the
  `price cap: not set` line now points to them instead of the settings file. The same
  variables work in the Docker image, and its `price cap: not set` line names them
  (`compose.example.yaml` lists them).
- **`cheap-eyes set`** also refuses a value that contains the key stored by the sign-in.
- **Install scripts.**
  - Files: `install/install.ps1` with `install.cmd` (Windows) and `install/install.sh`
    with `install.command` (macOS, Linux). The one-line forms are
    `irm …/install/install.ps1 | iex` and `curl -fsSL …/install/install.sh | sh`.
  - Node.js: the one on PATH when it is 22.21 or newer. Otherwise the current LTS from
    nodejs.org, checked against the release's `SHASUMS256.txt` and refused on a
    mismatch, goes into `%LOCALAPPDATA%\Programs\cheap-eyes` or
    `~/.local/share/cheap-eyes`. No admin rights, no PATH change.
  - musl Linux (Alpine) on x64 gets the official `linux-x64-musl` build, checked the
    same way. It needs `libstdc++`, `libgcc` and `libatomic`; without them the script
    stops before the download and names `apk add libstdc++ libatomic`. musl is told
    apart by `getconf GNU_LIBC_VERSION`, `ldd --version` and `/lib/ld-musl-*.so.1`.
    On arm64 musl, where nodejs.org has no build, it stops and points to the system
    Node.js or Docker. A downloaded Node is run once before it is put in place.
  - cheap-eyes from npm into the same folder; `CHEAP_EYES_INSTALL_SPEC` overrides what
    is installed.
  - The server is added, with absolute paths, to Claude Code (`claude mcp add --scope
    user`), Codex (`codex mcp add`, or the `[mcp_servers.cheap-eyes]` table of
    `~/.codex/config.toml`), Claude Desktop (`claude_desktop_config.json`, but not when
    the cheap-eyes extension is installed) and Cursor (`~/.cursor/mcp.json`). Each
    client counts only when it is present. Only the `cheap-eyes` and `cheap-eyes-local`
    entries are touched, and a changed file is backed up as `<file>.cheap-eyes.bak`.
  - Local and remote side by side: when a client's `cheap-eyes` entry is a remote
    server, it stays as it is and the local install is added as `cheap-eyes-local`; the
    summary says so. A `cheap-eyes-local` that is not this install's is kept and named.
    Uninstall removes this install's entries under either name and never the remote one.
  - The summary lists the Node.js used, the folder and each client.
  - A second run updates. `uninstall` removes exactly the entries of this install and
    the folder; `purge` also deletes the state folder.
  - The registration lives in the package (`src/clients.js`). The CI job `install` runs
    the scripts on Linux, macOS and Windows (PowerShell 5.1), with and without a Node.js
    on PATH, and in an Alpine container with the musl download. See
    [install scripts](docs/installation.md#install-scripts).
- **README: remote or local.** A remote server reads only its own machine's files;
  files on your computer need the local install (new section
  [`#local-install`](README.md#local-install), where the remote server's refusal
  already pointed), and both can be connected at once (the install scripts name the
  local one `cheap-eyes-local` next to a remote `cheap-eyes`). The README also gains a manual
  install for each client, with absolute paths.
- **Server instructions.** The MCP `initialize` answer carries `instructions` that say
  where files are read, so an agent with both servers can tell them apart: a stdio
  server "reads files on this computer", an HTTP server "reads files on
  the server only, not on the client's machine".
- **grep** runs in one worker per job, fed batches of lines; the 5 s pattern timeout
  applies per batch.
- A `schema` job's source copy of a plain text file holds the lines sent to the model,
  with their numbers (`lines_kept` in `index.json`); its sha256 still covers the whole
  file.
- Node.js 22.21 or newer (`engines`, the extension manifest): the stdio proxy needs
  `NODE_USE_ENV_PROXY`.
- `@modelcontextprotocol/server` 2.5.0 (adds the dependency `@opentelemetry/api`,
  Apache-2.0).

### Migration

- `max_file_bytes` no longer limits plain text files: it limits the text extracted from
  a document (and UTF-16 text, which is read whole). Plain text
  files follow the new `max_scan_bytes` (1 GiB). If your settings file sets
  `max_file_bytes`, `check-config` and `eyes_stats` show a `note:` line saying so; to
  keep plain text files at your old size, set `max_scan_bytes` to the same value. The
  Home Assistant app never had a `max_file_bytes` option; it gains `max_scan_bytes`.
- Plain text that is not valid UTF-8 is now read as windows-1251 instead of with `�`
  (above). To keep the 0.3 reading, set `text_charset_fallback` to `off`.
- A URL served as plain text is no longer capped by `max_url_bytes` (10 MB) but by
  `max_scan_bytes` (1 GiB), and `url_timeout_s` no longer caps its whole download.
- The size refusals have new wording (above); a script that matched
  `file too large`, `extracted text too large`, `document too large` or
  `job too large after filtering` needs the new texts.
- Node.js older than 22.21 is no longer supported.
- A job whose expected cost is above $0.25 now needs `confirm: true` (or `confirm_over_usd` raised or
  set to `off`). With cheap models most jobs stay far below it; the expensive ones are
  long documents with a large `max_tokens` on a pricey model.
- `kept text after filters over max_job_bytes` and the not-found refusals of an HTTP
  server have new wording.
- A stdio server without a key answers `OpenRouter sign-in needed: …` with a link
  instead of `OpenRouter key is not set`; HTTP servers keep the old answer. In
  `eyes_stats` the key line without a key reads `key: not set` and a `key source:` line
  follows the runtime line; `check-config` shows `openrouter key: set (env …)`,
  `set (stored file …)` or `NOT set (…)`.
- Signing in from the chat or with `login` writes `openrouter-key` into the state
  folder; `cheap-eyes logout` removes it.
- The install scripts replace an existing `cheap-eyes` entry in a client (such as
  `npx -y cheap-eyes` from `init`) with the installed copy. The entry's environment (key,
  proxy) and folders are carried over. A remote `cheap-eyes` entry is left alone, and the
  installed copy is added next to it as `cheap-eyes-local`.

## 0.3.0 — 2026-11-15

- **No settings file needed.** Every field has a default; a missing settings file is no
  longer an error. Settings come from arguments, then environment variables, then the
  file, then defaults; `check-config` names the source of every value that did not come
  from the file. New variables `CHEAP_EYES_READ_ROOTS`, `CHEAP_EYES_DAILY_BUDGET_USD`
  and `CHEAP_EYES_SETTINGS_UI`; an empty value counts as not set. The stdio server takes
  its read roots as arguments (`cheap-eyes <dir>...`).
- **Default read root.** Without read roots from any source, a stdio server reads the
  project folder (`CLAUDE_PROJECT_DIR`, else its working directory), never the home
  folder, a folder that contains it, or a drive root. With no read root the server still
  starts and URL jobs work. `serve --http` has no default.
- **`cheap-eyes set <key> [<value>...]`** writes one setting into the settings file
  (validated first; no value removes the key); it never takes the key or the token.
- **Models picked and pinned.** With no models in the settings, the first model job
  picks them: ZDR models the account allows, within the price cap (in $1 / out $4 per 1M
  tokens unless one is set), cheapest first, each tried on a built-in test job until two
  pass; the pick is pinned in `<state dir>/models.json` and used as the alias `auto`.
  Free variants are not picked. Probes are paid calls within the daily budget, logged
  as `tool: "probe"` and shown on their own line in `eyes_stats`. A pinned id that
  becomes unusable is skipped; when none is left the server picks again. `cheap-eyes
  models --pick` picks on request. The pick proves a model works, not that it reads
  best: `cheap-eyes bench` and `cheap-eyes set models.<alias> <id>` choose by quality.
- **Price cap in the request.** With a cap in force an id counts when one of its ZDR
  endpoints fits it, every request carries it as `provider.max_price`, and the budget
  reservation uses at most the cap. The model table shows lowest–highest prices.
- **`cheap-eyes init`.** A wizard on a terminal: network (asks for a proxy on HTTP 403
  and continues through it), key (browser sign-in to OpenRouter with PKCE, or paste;
  warns about a key without a spending limit), folders, the model pick, and the client
  (runs `claude mcp add` for Claude Code, or prints the JSON block). `check-config
  --live` adds the checks against OpenRouter.
- **Generated HTTP token.** `serve --http` no longer refuses to start without a token:
  it generates one into `<state dir>/token` and prints the connector path once.
  `cheap-eyes token` prints it again; `cheap-eyes token --new` replaces it.
- **Refusals name the action** for the setup in use: the extension settings in Claude
  Desktop, the app options in Home Assistant, the environment of the Docker container,
  an environment variable, the client's arguments, or `cheap-eyes set`. A stdio server
  with settings that cannot be used starts in a setup state: the tools are listed, and
  every call answers with the error and the fix.
- **Claude Desktop extension.** `cheap-eyes-<version>.mcpb` on each release: the
  OpenRouter key, the folders, a proxy field and the daily budget in its settings. The
  proxy is switched on in the same process with `http.setGlobalProxyFromEnv` where Node
  has it (24.14+, 25.4+); on an older Node from 22.21 on the server starts itself again
  through the proxy, and stays up in the setup state with the reason when that fails.
- **Docker image** `ghcr.io/st412m/cheap-eyes` (linux/amd64, linux/arm64): settings as
  environment variables, folders under `/input`, state and token in `/data`.
- **`cheap-eyes hook install [--project]`** and **`hook remove`** add and take out the
  Claude Code hook.
- `eyes_stats`, the start line and `check-config` show the Node version and the proxy
  state (never the proxy URL).
- `cheap-eyes.example.json` is gone; a short example lives in `docs/configuration.md`.

## 0.2.1 — 2026-10-26

- Security updates: `@modelcontextprotocol/server` 2.4.0 and `@modelcontextprotocol/node`
  2.1.2 (GHSA-46jr-4wx8-v453, GHSA-jm63-cq47-j5jp, GHSA-rvq5-wwqv-78pq), zod 4.6.7
  (GHSA-mrhx-c7xc-m3w5), doclines 0.1.1 with postal-mime 4.1.4 (GHSA-f2hq-32vh-53cc),
  hono 4.13.14 (GHSA-5r4p-p66f-jhc7).
- HTTP mode: a request body over 1 MiB is answered 413 before it is parsed (was 4 MiB).
- A tool call whose arguments hold more than 2000 array elements and object members in
  total is refused before validation, over stdio and HTTP.
- Markers: after lines skipped by a filter, at the top of a chunk that starts inside a
  section and in the second half of a re-split chunk, a line is preceded by the markers
  of all sections it is in, outermost first (`--- attachment: spec.pdf ---`, then
  `--- page 4 ---`), not only the innermost one.
- Mail: EML text follows postal-mime 4.1.4: body text dropped in some malformed messages
  is extracted; a `message/rfc822` attachment keeps the line endings of the message, so
  its size in the attachment list can differ.

## 0.2.0 — 2026-10-09

- **Documents.** `eyes_run` reads HTML, PDF (with a text layer), Word (DOCX, DOCM,
  DOTX, DOTM, DOC), RTF, PowerPoint (PPTX, PPTM, POTX, POTM, PPSX, PPT), OpenDocument
  text and presentations (ODT, OTT, ODP, OTP), EPUB, FB2 and mail (EML, MSG, with
  their attachments) as text, detected from the content; extraction is done by the
  `doclines` package. Tables come out one row per line, cells joined by ` | `. Refs and
  `extract` lines show the place of a line: `L123 (p.12)`, `L40 (slide 3)`,
  `L7 (chapter 2)`, `L12 (attachment: offer.pdf, p.2)`; JSON items carry it as `place`,
  and PDF pages also as `page`. A word split by a soft hyphen at a line end is joined.
  Spreadsheets (Excel, OpenDocument) are refused: tables need exact lookups, which grep
  or code does. Scanned PDFs, password-protected files, images and archives are refused
  with the reason before any model call. New limits `max_doc_bytes` (50 MB) and
  `extract_timeout_s` (60).
- **URLs.** `files` takes `http(s)` URLs; the server fetches the page itself, refuses
  private and local addresses (also against DNS rebinding), follows at most 5 redirects
  and reads only the content types of the formats above. New options `url_input`,
  `url_timeout_s`, `max_url_bytes`, and an optional `url_contact` for sites that refuse
  fetches without a contact.
- **Mode `grep`.** Matching windows with line numbers and places; no model, no cost.
- **Mode `schema`.** A JSON schema in, the same JSON out with a line ref and a verbatim
  quote for every value; chunks are merged, conflicting values reported, every field
  checked (`ok`, quote mismatch, bad ref, value not in quote, null, conflict). New
  config key `defaults.schema` (falls back to `defaults.extract`).
- **Source text with every result** for documents, URLs and schema jobs:
  `eyes_result {source}` pages and greps the text the model saw, so a quote can be
  verified without file access.
- **`cheap-eyes bench`.** Runs a suite with expected answers and reports recall,
  precision, invented values, conflicts and cost per model and per provider;
  `--max-usd` stops it early.
- **Longer answers.** Default `max_tokens` per mode: `extract` 16000, `schema` 8000,
  `draft` and `edits` 4096. A chunk cut by the output limit in `extract`, `edits` or
  `schema` is split in two and retried once.
- **Shorter reports.** `eyes_result {check: true}` lists only the items that are not
  `ok` (`check: "all"` for every item); lines over 400 characters are cut in paged
  views unless `full: true`.
- Quote checks treat soft hyphens and NBSP as whitespace-level differences (`ok~`).
- A file name in a ref may be the short form (`report.pdf:L5` for `docs/report.pdf`)
  when it matches one input file.
- Every tool has a title and all four MCP hints (`readOnlyHint`, `destructiveHint`,
  `idempotentHint`, `openWorldHint`).
- Listed in the MCP Registry as `io.github.st412m/cheap-eyes`.

## 0.1.0 — 2026-09-27

First release: the npm package `cheap-eyes` and the Home Assistant app in
`ha-addon/cheap_eyes/`.

- MCP server with exactly three tools: `eyes_run`, `eyes_result`, `eyes_stats`; stdio by
  default, Streamable HTTP with `serve --http` (secret path or bearer token, at least
  32 characters; OAuth discovery answers 404).
- Input pipeline without the model: `realpath` guard over `read_roots`, deny globs,
  `.gitignore`-aware globs, UTF-8/UTF-16 input, line range, log time window, grep in a
  worker with a timeout, chunking by the model's live context.
- Secret masking, always on, for file lines and the task: token shapes, key–value
  secrets, URL credentials, PEM blocks, YAML block values, custom patterns.
- OpenRouter only, Zero Data Retention endpoints only, prompt compression off; model
  ids live in config, context and price come from the live ZDR list; ids the account's
  guardrails or privacy settings do not allow (`GET /models/user`) are skipped and
  marked `blocked by account`; server-side fallback to the next id; daily budget with
  worst-case reservation.
- Mechanical checks per mode — `extract` (verbatim lines), `draft` (refs and hard
  tokens), `edits` (`old` exists once, masks untouched; never applied) — stored with
  every result and summarised in `eyes_stats` as a per-model pass rate.
- Results store served through `eyes_result` (paged, grep, check report, async jobs,
  cancel); optional export into `write_roots` with an exclusive-create guard and a
  manifest; retention for results and, optionally, exports.
- `cheap-eyes check-config`, `cheap-eyes models [--candidates]`.
- Optional Claude Code `PreToolUse` hook that denies whole-file reads of large text
  files.
- Home Assistant app, standalone `Dockerfile` and `compose.example.yaml`.
- `tools/scan-secrets.mjs` and CI: secret and private-address scan; tests on Node 22
  and 24, Linux and Windows.
