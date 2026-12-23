# Changelog

## 0.5.0 — 2026-12-23

### Fixed

- **Secrets in more everyday formats are now masked.** All earlier versions could
  send secrets in these forms to the model with some or all of the value still readable:

  - Assignments such as `PGPASSWORD`, `MQTT_PASS` and `smtpPass`, Russian labels,
    YAML blocks under the newly recognized keys, and defaults such as
    `${VAR:-value}` under secret keys.
  - Passwords in `curl -u`, MySQL-family commands, `sshpass -p`, Docker and Podman
    login, Redis CLI authentication, and values separated by a space from flags
    such as `--password` and `--token`.
  - `Cookie` and `Set-Cookie` values, secret XML elements and HTML or XML values
    identified by a `name` or `key` attribute, Markdown table cells and emphasized
    keys, and secrets in JSON escaped in logs.
  - Recognized tokens from GitLab, PyPI, npm, Hugging Face, Docker, DigitalOcean,
    Stripe, Slack apps and additional Slack token forms, Google, SendGrid, Yandex
    Cloud, Sentry, HashiCorp Vault, Grafana, Tailscale, Atlassian, Notion, Figma,
    Postman, Shopify, Databricks, Pulumi, Terraform Cloud, 1Password, Groq and xAI,
    plus age secret keys, Slack and Discord webhook URLs, signed URL signatures,
    Azure Storage account keys, and bcrypt, Unix crypt, Apache apr1 and Argon2 hashes.

  If you sent a file containing a secret in one of these forms through an earlier
  version, rotate that secret. A bare `pass: value`, `requirepass value`, backticked
  Markdown table labels, secrets in prose and other forms can still pass through.
  See [Secret masking](docs/security.md#secret-masking).
- **Interrupted model responses are handled even after the response starts.**
  On timeout the server tries an eligible fallback model if one is available.
  A dropped connection is retried. The estimated prompt cost counts toward the
  daily budget, where a failed read of the response body previously counted as $0.
- **Spending by model no longer double-counts jobs.** New jobs split charges between
  the models that incurred them. Old jobs with several models and no breakdown
  are counted once without a per-model split.
- **FB2 books with a DOCTYPE are recognized as books.** The document reader
  skips the declaration when extracting their text.
- **The document reader updates `domutils` to 4.1.2** to address a high-severity
  advisory in the dependency tree locked for this repository.

### Changed

- **Large extracts are read in pieces of about 180 KB.** In the log archive
  benchmark the model found 97 and 100 of 100 expected lines in two runs.
  Both attempts to read the archive as a single piece timed out. Raise
  [`max_extract_chunk_bytes`](docs/configuration.md#extract-chunk-size) if the task
  needs to connect distant parts of a file and the model has room for larger pieces.
- **Extract results are easier to scan.** The merged answer omits per-piece
  `NOT IN INPUT` lines and quotes of blank source lines. If every piece reports
  no matches, the result says `NOT IN INPUT` once. The header flags pieces
  where the model repeatedly gave the same lines. An identical bad line is kept
  once per piece, with a repeat count in the check report.
- **Extract cost estimates use the size of the text kept after filters.** The
  smaller expected output allowance avoids unnecessary `confirm_over_usd` prompts.
  Tasks asking for most lines can still cost as much as the high estimate, and
  extra calls can add to it.
- **Plain-text extracts keep masked context around checked quotes** in the local
  results store. [Privacy policy](PRIVACY.md#what-it-keeps-on-your-computer)
- **The standalone Docker image uses Node.js 22.24.0.**

### Added

- **Read the lines around a quote.** Use `eyes_result` with `around: N` to show
  up to 20 masked source lines on each side of a checked extract quote.
- **See what you paid by model and provider.** `eyes_stats {models: true}` shows
  recorded charges and the blended price per million input and output tokens.
- **See why a model in an alias was skipped.** Job headers and `eyes_stats` name
  unavailable IDs and their reasons. Job headers also flag models that cannot
  handle some of the planned pieces.
- **A warning for very small extract chunks.** A setting below 10,000 bytes
  can generate many paid requests.
- **Compare provider routing in benchmarks.** `cheap-eyes bench --sort none`
  omits the request to sort by price. The report names the providers that
  answered each run.

## 0.4.2 — 2026-12-17

### Fixed

- **Secrets after another pair on a line are now masked.** A password, token or key
  after a field such as `user=bob` could be sent to the model unchanged. This also
  affected secrets inside quoted log messages. All earlier versions are affected.
  If you sent a file containing a secret in this position, rotate that secret.
- **AWS access key ids and Slack tokens are now masked on their own**, without
  needing a secret key name beside them.
- **Numeric token counters stay readable.** Numbers under keys such as `token_count`
  or `prompt_token_budget` no longer turn into `[token]`. Numbers under secret keys
  such as `password` and `otp_token` are still masked.
- **Requests try the cheapest eligible ZDR endpoint first** (`provider.sort: "price"`),
  both with and without a price cap. That endpoint may be slower.
- **HTML, EPUB chapters and mail no longer include stray DOCTYPE text.** With
  doclines 0.1.2, a DOCTYPE with an internal subset no longer leaves `]>` or pieces of
  declarations in the extracted text. Entities declared there are never read or
  expanded.

## 0.4.1 — 2026-12-12

### Fixed

- **Windows: the stored OpenRouter key and the HTTP token are now limited to your user
  and SYSTEM for real.** 0.4.0 turned off the inherited access list of these files but
  kept entries a file was created with. When cheap-eyes runs with an elevated
  administrator's rights, a new file can carry its own entry for the Administrators
  group, and that entry stayed. cheap-eyes now reads the access list back after
  restricting the file and removes every other account; if that does not work, the key
  is still stored and the failure is logged. `check-config` also took the built-in
  Administrator account for a stranger, so it reported `key file: NOT protected` even for
  a correct file; it now recognizes that account as you, and the fix it prints removes
  the other accounts too. A key or token written by 0.4.0: run `cheap-eyes check-config`;
  if it says `NOT protected`, run the command it prints, or sign in again
  (`cheap-eyes login`, `cheap-eyes token --new`). See
  [key storage](docs/security.md#key-storage).
- **The Windows installer no longer fails when started from PowerShell 7.** Started from
  a PowerShell 7 window (for example through `install.cmd`), Windows PowerShell could not
  find `Get-FileHash`, and the install stopped right after downloading Node with *The
  term 'Get-FileHash' is not recognized*. The installer now computes the checksum
  without it. Nothing changes for an install that already worked.

## 0.4.0 — 2026-12-12

### Added

- **Sign-in from the chat.** A local (stdio) server without an OpenRouter key no longer
  refuses the first `eyes_run` or `eyes_stats`: it answers with a sign-in link for the
  assistant to show. OpenRouter creates a key labelled `cheap-eyes` for this computer;
  after signing in, ask again. The link works for 10 minutes, and the key is stored in
  `<state dir>/openrouter-key`, readable by this user only (see below). When OpenRouter refuses
  the stored key (HTTP 401), `eyes_run` and `eyes_stats` say so and give a new link.
  `CHEAP_EYES_OPENROUTER_KEY` wins over the stored key; `eyes_stats` (`key source:`) and
  `check-config` (`openrouter key:`) say which is in use, never the key. HTTP servers
  never sign in: their key is the operator's. The browser page is sent only after the
  key exchange and tells the truth: *Signed in — key stored*, or *Sign-in failed:
  <reason>; go back to the chat* (HTML-escaped; *still finishing, check the chat* after
  20 s). A failed exchange is reported once, as the first line of the next `eyes_run` or
  `eyes_stats` (*The last OpenRouter sign-in did not finish: <reason>*), before the new
  link; never the code or the verifier. Before giving a link the server makes one
  unauthenticated request to OpenRouter; when OpenRouter answers 403 (it refuses some
  regions), there is no link but how to set a proxy for this install, since the key
  exchange would be refused too. See
  [sign-in from the chat](docs/installation.md#sign-in-from-the-chat).
- **`cheap-eyes login` / `cheap-eyes logout`.** `login` runs the same sign-in from a
  terminal (opens the browser, warns about a key without a spending limit;
  `--no-browser` prints the link and takes the pasted code); `logout` deletes the stored
  key and says where to revoke it on openrouter.ai, where it stays valid until revoked.
  `login` makes the same check before the link (*cheap-eyes: no sign-in link: …*) and
  says why a sign-in did not finish.
- **`https_proxy` setting.** `cheap-eyes set https_proxy http://host:port` stores a proxy
  for OpenRouter for a local install (`http://<USER>:<PASS>@host:port` with a login;
  `set https_proxy ""` removes it). The stdio server, `serve --http`, `login`, `init`,
  `check-config`, `models` and `bench` use it, switched on in the process (Node 24.14+)
  or by a restart with `HTTPS_PROXY` (Node 22.21+). `CHEAP_EYES_HTTPS_PROXY` and an
  `HTTPS_PROXY` that Node uses take precedence. The install scripts take it as
  `-Proxy <url>` / `--proxy <url>` (`install.cmd proxy <url>`). See
  [proxy](docs/installation.md#proxy).
- **Install scripts.** A local install without typing commands: `install/install.ps1`
  with `install.cmd` (Windows) and `install/install.sh` with `install.command` (macOS,
  Linux), or one line: `irm …/install/install.ps1 | iex`,
  `curl -fsSL …/install/install.sh | sh`.
  - Node.js: the one on PATH when it is 22.21 or newer; otherwise the current LTS from
    nodejs.org, checked against the release's `SHASUMS256.txt`, goes into
    `%LOCALAPPDATA%\Programs\cheap-eyes` or `~/.local/share/cheap-eyes`. No admin
    rights, no PATH change. Alpine and other musl Linux on x64 get the official musl
    build, which needs `apk add libstdc++ libatomic`; on arm64 musl, which has no
    official build, the script points to the system Node.js or Docker.
  - The server is added, with absolute paths, to each client that is present: Claude
    Code (user scope), Codex (its CLI or `~/.codex/config.toml`) and Cursor. A changed
    config file is backed up as `<file>.cheap-eyes.bak`. The summary lists the Node.js
    used, the folder and each client.
  - Claude Desktop is never registered: the summary says *skipped: install the
    cheap-eyes extension (.mcpb) instead* with the release link. Claude Desktop's
    built-in Node.js refuses an entry that starts another Node.js, and the name would
    collide with the extension. An entry of this install that an earlier build put into
    `claude_desktop_config.json` is removed on install, update and uninstall (backup
    `.cheap-eyes.bak`; other servers and the app's settings kept byte for byte).
  - `-Proxy <url>` / `--proxy <url>` writes the `https_proxy` setting with the installed
    launcher.
  - Running it again updates. `uninstall` removes exactly the entries of this install
    and its folder; `purge` also deletes the state folder. See
    [install scripts](docs/installation.md#install-scripts).
- **Folders outside the read roots.** `cheap-eyes set read_roots --add <dir>...` and
  `--remove <dir>...` edit the list instead of replacing it (also for `write_roots`;
  the replace form stays). A path outside the read roots is refused with the command
  that adds its folder (the launcher with its full path for an install made by the
  install scripts, else `cheap-eyes`), and the agent is told: *Ask the user to add the
  folder; do not copy the file elsewhere to get around this.* The install scripts take
  `-ReadRoots <dir>[,<dir>]` / `--read-roots <dir>` and run `set read_roots --add` with
  the installed launcher. See [`cheap-eyes set`](docs/configuration.md#cheap-eyes-set).
- **A key without a spending limit is said so.** A key made by the sign-in has no limit,
  and OpenRouter's sign-in cannot set one. The browser page, the first `eyes_run` or
  `eyes_stats` answer after the sign-in, and `cheap-eyes login` say *this key has no
  spending limit: set one at openrouter.ai -> Keys -> cheap-eyes (it is the real
  ceiling)*; `eyes_stats` repeats it while the key's limit is null.
- **Local and remote side by side.** New README section
  [remote or local](README.md#remote-or-local): a remote server reads only its own
  machine's files, files on your computer need the [local install](README.md#local-install),
  and both can be connected at once. When a client already has a remote server named
  `cheap-eyes`, the install scripts leave it as it is and add the local one as
  `cheap-eyes-local`. The MCP `initialize` answer now carries `instructions` that say
  where files are read ("reads files on this computer" over stdio, "reads files on the
  server only, not on the client's machine" over HTTP), so the agent can tell the two
  apart. The README also gains a manual install for each client.
- **Collapse repeats.** New `eyes_run` argument `collapse` (default `false`): a run of
  consecutive lines that are equal once digits, hex runs, UUIDs and timestamps are
  normalised is sent once, followed by `… repeated N more times (lines A–B)`. Refs keep
  the file's line numbers, and a quote of a folded line is checked against the run's
  first line. The header shows `collapse: N lines folded into M`; `check.json` has
  `filters.collapse` and per file `lines_folded` / `runs_folded`. See
  [collapse](docs/tools.md#collapse).
- **Cost estimate and confirm.** `dry_run` shows the kept bytes, the estimated input
  tokens, the chunks and the cost for the chosen model as low / expected / high (also in
  `check.json` under `estimate`). New
  setting `confirm_over_usd` (default $0.25; `off` switches it off; `cheap-eyes set`,
  `CHEAP_EYES_CONFIRM_OVER_USD`, the Home Assistant option of the same name): a job whose
  expected cost is above it is refused before any model call, with the estimate and the
  same call plus `confirm: true` to run it anyway. `confirm` does not lift
  `daily_budget_usd`. See [cost estimate and confirm](docs/tools.md#cost-estimate-and-confirm).
- **Charset fallback for plain text.** Plain text whose start is not valid UTF-8 (and
  that has no BOM) is decoded with the new setting `text_charset_fallback` (default
  `windows-1251`; any WHATWG label; `off` switches it off; `cheap-eyes set`,
  `CHEAP_EYES_TEXT_CHARSET_FALLBACK`, the Home Assistant option of the same name). Text
  that starts as valid UTF-8 and has bad bytes later stays UTF-8 with `�`. The charset
  used is in `check.json` and the source index (`encoding`, `encoding_note`), and the
  `eyes_run` header shows a `charset:` line when it is not UTF-8. An unknown label is a
  settings error. See
  [charset of plain text](docs/configuration.md#charset-of-plain-text).
- **Price cap notice.** `max_price_usd_per_mtok` stays without a default. While it is
  not set, `eyes_stats` and the end of `cheap-eyes init` show a `price cap: not set` line
  (what runs without one and how to set it in this setup), and every `eyes_run` header
  whose requests carry no price cap shows `no price cap set`. Picked models keep the
  built-in cap of in $1 / out $4 per 1M tokens. See
  [without a price cap](docs/configuration.md#without-a-price-cap).
- **Price cap in the extension and Docker.** The Claude Desktop extension has new
  optional fields **Price cap: input / output** (USD per 1M tokens), passed as the new
  variables `CHEAP_EYES_MAX_PRICE_IN` / `CHEAP_EYES_MAX_PRICE_OUT` (both or neither). The
  same variables work in the Docker image (`compose.example.yaml` lists them).
- **Privacy policy.** [PRIVACY.md](PRIVACY.md): what goes to OpenRouter and to the pages
  you name, how Zero Data Retention is requested, the sign-in, what is kept locally and
  for how long, with a link to OpenRouter's own privacy policy. Linked from the README,
  the Home Assistant app and the extension; the extension's `privacy_policies` lists only
  this file.
- **HTTP error answers are logged.** One line per answer with status 400 or above, from
  the server or the SDK: method, status, reason, JSON-RPC method,
  `MCP-Protocol-Version`. 404s stay silent (scanner traffic). Never the token, the path
  or the body. See [troubleshooting](docs/troubleshooting.md#http-error-lines-in-the-log).

### Changed

- **Large plain text files.** A local plain text file is read as a stream, line by line,
  with `grep`, `time` and `#L` ranges applied while it is read: only the kept lines are
  held, and a range stops reading after its last line. A log far larger than
  `max_job_bytes` now passes when a filter narrows it. The new setting `max_scan_bytes`
  (default 1 GiB; `cheap-eyes set`, `CHEAP_EYES_MAX_SCAN_BYTES`, the Home Assistant
  option of the same name) caps the file. Lines, line numbers and masking are those of
  0.3 for the same file. UTF-16 text and documents are read whole, as before.
- **URLs served as plain text are streamed** the same way: `text/plain`,
  `text/markdown`, `text/csv`, `application/json` and the newly accepted
  `text/tab-separated-values`, `text/x-log` and `application/x-ndjson`. They are capped
  by `max_scan_bytes`, their charset comes from `Content-Type` (else the fallback check),
  and `url_timeout_s` limits each wait for data
  (`URL stalled: no data for N s`), not the whole download. Pages, documents and UTF-16
  text keep `max_url_bytes` and the total timeout.
- **Refusals say what to do.** Size refusals name the limit and the setting to raise:
  `file over max_scan_bytes`, `kept text after filters over max_job_bytes` (which also
  suggests `grep`, `time`, `#L` and `collapse: true`), `document over max_doc_bytes (raw
  size, images included)`, `text extracted from the document over max_file_bytes`. A job
  stops reading as soon as its kept lines pass `max_job_bytes`. A server reached over
  HTTP, given a path it does not have (or a Windows path on another system), says the
  file is probably on the client's machine and points to the
  [local install](README.md#local-install); a path outside its read roots gets the same
  advice as a possibility. A stdio server keeps its wording. See
  [troubleshooting](docs/troubleshooting.md#a-file-or-a-job-is-refused-as-too-large).
- **Claude Desktop extension:** the OpenRouter key field is optional (empty: sign in from
  the chat).
- `cheap-eyes set` also refuses a value that contains the key stored by the sign-in.
- **HTTP 403 from OpenRouter.** Any 403 that is not an OpenRouter error about the key
  (such as `{"success": false, "error": "Access denied by security policy."}`) now reads
  as the region refusal, with OpenRouter's text and how to set a proxy in this setup; for
  a local install, `cheap-eyes set https_proxy` with the launcher's full path.
- **The proxy is shown.** The start line, `check-config` and `eyes_stats` show where the
  proxy comes from (`env CHEAP_EYES_HTTPS_PROXY`, `env HTTPS_PROXY`,
  `https_proxy in <file>`) and the proxy with its login masked
  (`http://***:***@host:port`); before, only the state.
- **Claude Desktop docs:** install the `.mcpb` from **Settings → Desktop app →
  Extensions** (drag the file in, or **Advanced settings**), and how to finish an
  extension whose settings dialog was cancelled.
- `grep` runs in one worker per job; the 5 s pattern timeout applies per batch of lines.
- A `schema` job's source copy of a plain text file holds only the lines sent to the
  model, with their numbers (`lines_kept` in `index.json`); its sha256 still covers the
  whole file.
- Node.js 22.21 or newer is required (the stdio proxy needs `NODE_USE_ENV_PROXY`).
- `@modelcontextprotocol/server` 2.5.0, which adds the dependency `@opentelemetry/api`
  (Apache-2.0).

### Fixed

- **The stored key and the HTTP token on Windows were readable by others.** The mode
  0600 does nothing on Windows: the files inherited the access list of
  `%LOCALAPPDATA%`, which Codex opens to `CodexSandboxUsers`. They are now restricted
  with `icacls <file> /inheritance:r /grant:r *<user SID>:F *S-1-5-18:F` before the
  secret is written (the user's SID from `whoami /user`; SYSTEM by its SID, so it works
  on any language of Windows). If that fails the file is kept and the failure logged;
  `check-config` shows who can open the key and token files (`key file:`,
  `token file:`) and the fix. See [key storage](docs/security.md#key-storage).
- **Console output is ASCII.** Windows PowerShell 5.1 showed "—" from the installer and
  the CLI as "тАФ". Every string the CLI, the install scripts and the server print to a
  console uses "-", "->" and "..."; a test fails on other characters there (tool
  results may still carry them).
- **Claude Desktop path.** The installer and `init` now name the right place:
  Settings -> Desktop app -> Extensions (drag the .mcpb into that window, or Advanced
  settings -> install from file). `init --client claude-desktop` no longer prints a
  `claude_desktop_config.json` block.

- **HTTP: an oversized request now gets its 413.** A request body over 1 MiB is read and
  discarded (within 4 MiB / 5 s) and answered 413 with `Connection: close`, so the client
  sees the 413 instead of a connection reset (seen on Windows); a `Content-Length` over
  5 MiB is refused at once. A body that is not valid JSON gets 400 with a JSON-RPC parse
  error. The body of a request refused by the token or `Host`/`Origin` checks is still
  never read.

### Migration

- `max_file_bytes` no longer limits plain text files: it limits the text extracted from
  a document (and UTF-16 text, which is read whole). Plain text files follow the new
  `max_scan_bytes` (1 GiB). If your settings file sets `max_file_bytes`, `check-config`
  and `eyes_stats` show a `note:` line saying so; to keep plain text files at your old
  size, set `max_scan_bytes` to the same value. The Home Assistant app never had a
  `max_file_bytes` option; it gains `max_scan_bytes`.
- Plain text that is not valid UTF-8 is now read as windows-1251 instead of with `�`.
  To keep the 0.3 reading, set `text_charset_fallback` to `off`.
- A URL served as plain text is no longer capped by `max_url_bytes` (10 MB) but by
  `max_scan_bytes` (1 GiB), and `url_timeout_s` no longer caps its whole download.
- A job whose expected cost is above $0.25 now needs `confirm: true` (or
  `confirm_over_usd` raised or set to `off`). With cheap models most jobs stay far below
  it; the expensive ones are long documents with a large `max_tokens` on a pricey model.
- Refusals have new wording: a script that matched `file too large`,
  `extracted text too large`, `document too large` or `job too large after filtering`,
  or the not-found answers of an HTTP server, needs the new texts.
- A stdio server without a key answers `OpenRouter sign-in needed: …` with a link
  instead of `OpenRouter key is not set`; HTTP servers keep the old answer. In
  `eyes_stats` the key line without a key reads `key: not set`, and a `key source:` line
  follows the runtime line; `check-config` shows `openrouter key: set (env …)`,
  `set (stored file …)` or `NOT set (…)`.
- Signing in from the chat or with `login` writes `openrouter-key` into the state
  folder; `cheap-eyes logout` removes it.
- Node.js older than 22.21 is no longer supported.
- The install scripts replace an existing local `cheap-eyes` entry in a client (such as
  `npx -y cheap-eyes` from `init`) with the installed copy; its environment (key, proxy)
  and folders are carried over. A remote `cheap-eyes` entry is left alone, and the
  installed copy is added next to it as `cheap-eyes-local`.
- The install scripts no longer add cheap-eyes to Claude Desktop, and remove an entry of
  this install that a 0.4.0 pre-release build of them added there. Install the `.mcpb`
  extension instead.
- Refusal texts: *outside read roots* and *no read roots* end with `To add its folder:`
  and the command, then the sentence for the agent; several refusals that used " — "
  now use " - " (*unsupported format*, *encrypted document*, *the file is probably on
  your machine*, *blocked by the account's guardrails … -> Guardrails*, *… - result …
  saved as failed*), the eyes_run header says `eyes_run result: <id> - FAILED`, and the
  model table shows price ranges as `$0.1-$0.2`. A script that matched the old texts
  needs the new ones.
- `check-config` has new lines `key file:` and `token file:` when those files exist.
- The proxy line of `check-config` and `eyes_stats` reads `HTTPS_PROXY set (from …):
  <masked URL>`; a script that matched `HTTPS_PROXY set` alone still matches its start.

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
