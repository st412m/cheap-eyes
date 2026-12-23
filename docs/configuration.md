# Configuration

Everything works without a settings file: every field has a default, the read root of
a stdio server defaults to the project folder, and the models are picked on the first
job. This page covers where settings come from, `cheap-eyes set`, the settings file and
every field, the environment variables, the commands, and where the server keeps its
files. Read it when you want to change a default or when `check-config` reports an
error. The Home Assistant app writes its settings from its options; see
[the app documentation](../ha-addon/cheap_eyes/DOCS.md).

## Where settings come from

First source wins, per field:

1. **Arguments.** A stdio server takes its read roots as arguments:
   `cheap-eyes /home/me/notes /home/me/logs`. A folder argument must contain a path
   separator; a folder named like a command is passed as `./serve`.
2. **Environment variables** (below). An empty value counts as not set.
3. **The settings file.**
4. **Defaults** (the table of fields).

`cheap-eyes check-config` prints every value in force and, for each one that did not
come from the file, its source: `arguments`, `env CHEAP_EYES_READ_ROOTS`, `default`.

## Default read root

When no source names `read_roots`, a stdio server reads the project folder:

1. `CLAUDE_PROJECT_DIR` (Claude Code sets it for the servers it starts), when it is an
   absolute path of an existing folder;
2. otherwise the working directory of the process.

The folder is resolved (symlinks followed) and refused as a default when it is the home
folder, a folder that contains the home folder, or a filesystem or drive root. Then
there is no read root: the server still starts, URL jobs work, and a file path is
refused with how to add a folder. The start line and `check-config` say
`read roots: <path> (default: project folder)` or `read roots: none`, with the reason
when the project folder was refused. `serve --http` has no default: no read roots given
means none.

## `cheap-eyes set`

```sh
cheap-eyes set read_roots /home/me/notes /home/me/logs
cheap-eyes set read_roots --add /var/log/app
cheap-eyes set read_roots --remove /home/me/logs
cheap-eyes set daily_budget_usd 2
cheap-eyes set max_price_usd_per_mtok 0.5 2
cheap-eyes set https_proxy http://proxy.example.com:3128
cheap-eyes set read_roots
cheap-eyes set https_proxy ""
```

`set <key> <value>...` writes one setting into the settings file (it creates the folder
and the file); `set <key>` with no value removes the key, so the default applies again
(for `https_proxy`, one empty value `""` does the same).
Without a global install, run the same through `npx -y cheap-eyes set …`.

- Settable: every scalar field, `read_roots`, `write_roots` and `deny_globs` (one
  argument per item; the whole list each time), `defaults.<mode>`, `time.default_tz`,
  `hook.max_bytes`, `max_price_usd_per_mtok <in> <out>` (both halves; `.in` and `.out`
  change one half of an existing cap), and `models.<alias>` (ids separated by commas;
  reasoning `none`).
- The result is validated before it is written; on an error nothing is written and
  the message names the field.
- `read_roots` and `write_roots` also take `--add <dir>...` and `--remove <dir>...`
  right after the name: they edit the list in the settings file instead of replacing
  it. Folders are resolved against the current folder and compared without case on
  Windows; one already in the list is reported and not repeated; `--remove` of a folder
  that is not in the list is refused, and removing the last one removes the key. With
  `read_roots` not set before, `--add` says that the default (the project folder of the
  client) no longer applies once the list exists. A refusal *outside read roots* names
  `--add` with the folder of the refused file.
- A folder that does not exist is written with a warning that names it.
- It says where it wrote, that a running server uses the change after a restart (over
  stdio: restart the client), and warns when an environment variable or the arguments
  override the key.
- It never takes the OpenRouter key or the HTTP token.
- `https_proxy` takes one `http://` or `https://` URL, with a login in it when the proxy
  needs one (`http://<USER>:<PASS>@host:port`). `set` prints it with the login masked
  (`http://***:***@host:port`), reminds that the file keeps it in plain text, and warns
  when `CHEAP_EYES_HTTPS_PROXY` or an `HTTPS_PROXY` that Node uses takes precedence.
- When `CHEAP_EYES_CONFIG` or `./cheap-eyes.json` is the file in force, `set` writes
  that file and says so.

## The settings file

A JSON file, found in this order (first hit wins):

1. the env var `CHEAP_EYES_CONFIG` (set and missing is an error);
2. `./cheap-eyes.json` in the current directory;
3. `%APPDATA%\cheap-eyes\config.json` on Windows, `~/.config/cheap-eyes/config.json`
   elsewhere (the file `cheap-eyes set` writes).

Unknown fields are errors that name the field. Every path must be absolute (on Windows
a drive letter or `\\host\share\…`; remember to double backslashes in JSON). A
top-level `$comment` (string or list of strings) is allowed and ignored.

A short example (the model id is a placeholder; the pick of [models](models.md) needs
none):

```json
{
  "read_roots": ["/home/me/notes", "/home/me/logs"],
  "daily_budget_usd": 2,
  "max_price_usd_per_mtok": { "in": 0.5, "out": 2 },
  "models": { "fast": { "ids": ["<openrouter model id>"], "params": { "reasoning": { "effort": "none" } } } },
  "defaults": { "extract": "fast", "draft": "fast", "edits": "fast" }
}
```

A stdio server that finds the file broken still starts, in a setup state: the client
gets the tool list, and every call answers with the error and what to fix.
`check-config` exits 1, and `serve --http` refuses to start.

## Fields

| Field | Default | Meaning |
|---|---|---|
| `read_roots` | none (stdio: the project folder) | Folders or single files the server may read. |
| `deny_globs` | `[]` | Added to the built-in list (`.env*`, `*.key`, `*.pem`, `id_*`, `secrets.yaml`, `*.db`, `.git/**`, `node_modules/**`), never replacing it. |
| `state_dir` | per OS | Results store, usage log, export manifest, the picked models, the HTTP token. Default `%LOCALAPPDATA%\cheap-eyes` or `~/.local/state/cheap-eyes`; the env var `CHEAP_EYES_STATE_DIR` wins over both. |
| `results_retention_days` | `14` | Results older than this are pruned. |
| `results_max_mb` | `500` | Above this, the oldest results are pruned. |
| `write_roots` | `[]` | Where exports may go. Empty = export off; the server writes nowhere outside `state_dir`. |
| `export_dir` | none | Copy every result here (must lie inside `write_roots`). |
| `export_retention_days` | `0` | `0` = exports are never deleted; `N` = the server deletes its own unmodified exports older than N days. |
| `models` | `{}` | Empty: the server picks models. Or `{alias: {ids: [...], params: {...}}}`; see [models](models.md). |
| `defaults` | `{}` | Alias per mode: `{extract, draft, edits, schema}`. Each must be an alias defined in `models`; `schema` falls back to the `extract` alias. |
| `max_price_usd_per_mtok` | none (picked models: in 1, out 4) | `{in, out}` in USD per 1M tokens: an id counts only when one of its ZDR endpoints fits, and every request carries it as `provider.max_price`. |
| `max_context` | live | Optional cap on the context used for chunking. |
| `allow_raw_model_ids` | `false` | Let `eyes_run.model` take a raw OpenRouter id instead of an alias. |
| `daily_budget_usd` | `1.0` | Local cap per UTC day; `null` switches it off explicitly. |
| `confirm_over_usd` | `0.25` | A job whose expected cost (the mean ZDR prices within the cap, not the upper end the daily budget reserves) is over this is refused before any model call, with the estimate, until it is repeated with `confirm: true`. `null` switches it off. See [cost estimate and confirm](tools.md#cost-estimate-and-confirm). |
| `max_scan_bytes` | 1 GiB | Plain text without a UTF-16 BOM, local files and URLs served as text: the largest the server reads. A file over it is refused by its size before it is read, a URL when its body crosses it. See [file size limits](#file-size-limits). |
| `text_charset_fallback` | `windows-1251` | Plain text whose first 64 KiB are not valid UTF-8 is decoded in this charset. Any WHATWG encoding label (`koi8-r`, `iso-8859-5`, `windows-1252`, …); `null`, `""` or `"off"` switch it off. See [charset of plain text](#charset-of-plain-text). |
| `max_file_bytes` | 2 MB | The text extracted from a document, attachments included; for UTF-16 text files and fetched pages, which are read whole, the file. |
| `max_doc_bytes` | 50 MB | Raw size of a document (every format but plain text) before extraction, images included; the decoded attachments of a message together get a separate `max_doc_bytes` of their own. |
| `extract_timeout_s` | `60` | One extraction; it runs in a worker thread and is stopped after this. |
| `max_job_bytes` | 5 MB | What goes to the model: the kept lines of every file after `grep`, `time` and `#L` ranges, rendered. |
| `max_extract_chunk_bytes` | `180000` | Target UTF-8 bytes per `extract` chunk, including line numbers, file headers, document markers and overlap. The model context can require smaller chunks. A long line gets its own chunk if it fits the context budget. |
| `max_files` | `200` | Cap on files per job. |
| `concurrency` | `3` | Chunks in flight at once. |
| `timeout_s` | `180` | Per model call. |
| `url_input` | `true` | Allow `http(s)` URLs in `eyes_run.files`; `false` refuses them. |
| `url_contact` | empty | Optional, leave empty. Only for sites that refuse automated fetches without a contact (HTTP 403). The value is sent to every site the server fetches; it does not need to be a real address, e.g. `cheap-eyes@example.com`. 1–100 printable ASCII characters without `(`, `)` or `;`. Anything else is a settings error. It is shown by `check-config` and never goes into the usage log or a result. |
| `url_timeout_s` | `30` | A URL read whole: the whole fetch, redirects included. A URL served as plain text: until the response headers, then each gap between chunks (a long but steady download is not cut). |
| `max_url_bytes` | 10 MB | One fetched URL read whole (pages, documents), counted while streaming; over it the URL is refused. URLs served as plain text follow `max_scan_bytes`. |
| `mask.extra_patterns` | `[]` | Your own regexes, masked as `[token]`. |
| `hook.max_bytes` | `30720` | Threshold for the [hook](hook.md). |
| `time.default_tz` | `UTC` | How to read log timestamps that carry no offset. |
| `https_proxy` | none (direct) | A proxy for the calls to OpenRouter and for fetched `https://` URLs, for where OpenRouter refuses your network: `http://host:port` or `http://<USER>:<PASS>@host:port` (`https://` too). Used by the stdio server, `serve --http`, `login`, `init`, `check-config`, `models` and `bench`, switched on in the process (Node 24.14+) or by a restart with `HTTPS_PROXY` (Node 22.21+). `CHEAP_EYES_HTTPS_PROXY` and an `HTTPS_PROXY` that Node uses take precedence. Shown with the login masked. See [proxy](installation.md#proxy). |

### Without a price cap

`max_price_usd_per_mtok` has no default: the cap is your choice. While it is not set:

- models named in `models` run without one: a request may go to any ZDR endpoint of the
  model at that endpoint's price, and the daily budget reserves for each call at the
  model's most expensive ZDR price;
- picked models (no `models` in the settings) still run under the built-in cap in $1 /
  out $4 per 1M tokens.

`eyes_stats` and the end of `cheap-eyes init` then show a `price cap: not set` line, and
every `eyes_run` header whose requests went out without a cap shows `no price cap set`,
so the agent can tell you. To set one (USD per 1M input and output tokens):

```sh
cheap-eyes set max_price_usd_per_mtok 0.5 2
```

or in the settings file `"max_price_usd_per_mtok": { "in": 0.5, "out": 2 }`. In the Home
Assistant app it is the **Price cap** option (both halves); in the Claude Desktop extension
the two **Price cap** fields (input and output), which it passes as
`CHEAP_EYES_MAX_PRICE_IN` / `CHEAP_EYES_MAX_PRICE_OUT`; in the Docker image those two
variables in the environment of the container (both or neither). With a cap, an id counts only when one of its ZDR endpoints fits it and every request carries it
as `provider.max_price`; see [models](models.md#price-cap).

### File size limits

Four limits, each refused with its own message (never truncated):

- `max_scan_bytes` (1 GiB): plain text (logs, notes, CSV, JSON) without a UTF-16 BOM: a
  local file, or a URL served as one of the text types listed in
  [tools](tools.md#url-input). The server reads it as a stream, line by line, and applies
  `grep`, `time` and a `#L` range while reading: only the kept lines are held, and a
  range stops the reading after its last line. Refusal: `file over max_scan_bytes`;
  for a URL `URL refused: <host> sent more than max_scan_bytes`, as soon as the body
  crosses it (at once when its Content-Length does).
- `max_job_bytes` (5 MB): the kept lines of the whole job, as sent to the model. A file
  far larger than this passes when a filter narrows it. Refusal: `kept text after
  filters over max_job_bytes`; reading stops as soon as the kept lines alone pass it.
- `max_doc_bytes` (50 MB): the raw size of a document, images included. Refusal:
  `document over max_doc_bytes (raw size, images included)`.
- `max_file_bytes` (2 MB): the text extracted from a document. A document full of
  images with little text passes. Refusal: `text extracted from the document over
  max_file_bytes`. UTF-16 text files and pages fetched by URL are still read whole
  and limited by it (`file over max_file_bytes`).

A URL read whole (a page, a document, UTF-16 text) is also capped by `max_url_bytes`
(10 MB) as it arrives; a URL served as plain text is not.

To raise one: `cheap-eyes set max_scan_bytes 4294967296`, the same key in the settings
file, `CHEAP_EYES_MAX_SCAN_BYTES` for `max_scan_bytes`, or the option
`max_scan_bytes` of the Home Assistant app.

**Upgrading from 0.3.** Before 0.4.0 `max_file_bytes` also capped plain text files. A
value of it in your settings file now limits only text extracted from documents (and
UTF-16 text and pages); plain text files follow `max_scan_bytes`. `check-config` and
`eyes_stats` say so in a `note:` line while the value is set. To keep plain text
files at your old size, set `max_scan_bytes` to the same number.

### Extract chunk size

`extract` sends large inputs in smaller pieces so a model is less likely to miss
matching lines. Each call sees one piece. A task that depends on a connection
between distant lines can miss it when those lines land in different chunks.
Set `max_extract_chunk_bytes` in the settings file or the Home Assistant app, or
run `cheap-eyes set max_extract_chunk_bytes 360000` to raise it. To try the change
without calling a model, use `eyes_run` with `dry_run: true`.
The value is in bytes. `set`, `check-config` and server startup warn below
10,000 bytes because small chunks can create many paid calls.
The fixed model-selection probe uses the standard target regardless of this setting.

The default of 180,000 bytes suits logs and notes. Try 60,000 to 120,000 bytes
for source code, where many short matches can sit close together. In tests with
DeepSeek V4.1 Flash on one file of each kind (2 to 5 runs per tested size), the
smaller chunks found an average of 65 to 69 of 80 matching code lines, versus 55
at the default. They also returned 1 to 76 lines outside the expected set per run,
versus 31 to 256 at the default. On the log, 90,000 and 120,000 bytes found an
average of 93 and 92 of 100 matches, versus 98 at the default. Results vary by model.

### Charset of plain text

Plain text read as a stream (local files and URLs served as text) is decoded so:

1. A URL whose Content-Type names a charset this Node can decode is decoded in it,
   unless the body starts with a BOM.
2. A UTF-8 BOM means UTF-8. A UTF-16 BOM sends the file to the whole-file reader.
3. Otherwise the first 64 KiB are checked: valid UTF-8 (a character cut at the 64 KiB
   boundary does not count) means UTF-8; anything else means the whole text is decoded
   with `text_charset_fallback` (default `windows-1251`).

The limit of the check: a text whose first 64 KiB are valid UTF-8 and that has invalid
bytes later stays UTF-8, and those bytes become `�` (U+FFFD), as in 0.3. A single-byte
charset cannot be told from another by its bytes: the fallback is one fixed charset,
not a guess. With it off (`"off"`), such text is read as UTF-8 with `�`, as in 0.3.

The charset used is the `encoding` of the file in `check.json` and in the source index;
when it is not UTF-8 by default, `encoding_note` says why (`fallback: not valid UTF-8`,
`Content-Type`) and the `eyes_run` header shows a line such as
`charset: windows-1251 (fallback: not valid UTF-8)`. Quote checks compare against the
decoded text. `check-config` shows the setting on its `charset:` line. A Node build that
cannot decode windows-1251 starts with the fallback off by default and `check-config`
says so; a charset named in the settings that this Node cannot decode is a settings
error.

Documents (PDF, Word, HTML and the rest) are not affected.

To change it: `cheap-eyes set text_charset_fallback koi8-r` (or `off`), the same key in
the settings file, `CHEAP_EYES_TEXT_CHARSET_FALLBACK`, or the option
`text_charset_fallback` of the Home Assistant app (empty = off).

## Environment variables

| Variable | |
|---|---|
| `CHEAP_EYES_OPENROUTER_KEY` | The OpenRouter key; never logged, echoed or put in error messages. Wins over the key stored by the [sign-in](#the-openrouter-key). |
| `CHEAP_EYES_MAX_PRICE_IN`, `CHEAP_EYES_MAX_PRICE_OUT` | `max_price_usd_per_mtok` `in` and `out`: positive numbers of USD per 1M tokens, both or neither (one alone is a settings error). The Claude Desktop extension fills them from its Price cap fields; in the Docker image, set them in the environment of the container. |
| `CHEAP_EYES_READ_ROOTS` | `read_roots`: absolute paths joined by `;` on Windows, `:` elsewhere. |
| `CHEAP_EYES_DAILY_BUDGET_USD` | `daily_budget_usd`: a positive number, or `off`. |
| `CHEAP_EYES_CONFIRM_OVER_USD` | `confirm_over_usd`: a positive number, or `off`. |
| `CHEAP_EYES_MAX_SCAN_BYTES` | `max_scan_bytes`: a positive whole number of bytes. |
| `CHEAP_EYES_TEXT_CHARSET_FALLBACK` | `text_charset_fallback`: a WHATWG encoding label, or `off`. |
| `CHEAP_EYES_CONFIG` | Path of the settings file; wins over the other locations. |
| `CHEAP_EYES_STATE_DIR` | The state directory; wins over `state_dir` and the default. |
| `CHEAP_EYES_HTTP_TOKEN` | The token for [HTTP mode](installation.md#http-mode); wins over the saved one. |
| `CHEAP_EYES_SETTINGS_UI` | Set by a launcher (the Claude Desktop extension, the Docker image, the Home Assistant app): names where a person changes settings, so refusals point there. |
| `CHEAP_EYES_HTTPS_PROXY` | A proxy passed by a stdio launcher that cannot set `HTTPS_PROXY` itself (the Claude Desktop extension); wins over `HTTPS_PROXY` and the `https_proxy` setting. See [proxy](installation.md#proxy). |
| `HTTPS_PROXY` / `HTTP_PROXY` + `NODE_USE_ENV_PROXY` | An outbound [proxy](installation.md#proxy) for OpenRouter and for fetched URLs (`HTTP_PROXY` for `http://` URLs). An `HTTPS_PROXY` that Node uses wins over the `https_proxy` setting; one it ignores (no `NODE_USE_ENV_PROXY`) does not. |

## Commands

```text
cheap-eyes [<dir>...]       MCP server on stdio (default); the folders are the read roots
cheap-eyes serve --http [--port 3400] [--host 127.0.0.1] [--token-file F]
                            MCP server over Streamable HTTP
cheap-eyes token [--new]    print the connector path and the Bearer line; --new replaces the token
cheap-eyes set <key> [<value>...]
                            write a setting into the settings file; no value: the default
cheap-eyes init [--client C] [--roots <dir>...] [--proxy URL] [--no-browser] [--yes]
                            set-up on a terminal: network, key, folders, models, client
cheap-eyes login [--no-browser]
                            sign in to OpenRouter in the browser; the key is stored in
                            the state folder (see the OpenRouter key below);
                            --no-browser: open the link anywhere, paste the code
cheap-eyes logout           delete the stored key (revoke it on openrouter.ai too)
cheap-eyes hook install [--project] | hook remove [--project]
                            the Claude Code hook; see hook.md
cheap-eyes check-config [--live]
                            validate the settings, print what is in force; --live adds
                            the checks against OpenRouter
cheap-eyes models [--candidates [--min-context N] [--max-price-in USD]]
                            model table from OpenRouter (USD per 1M tokens)
cheap-eyes models --pick    with no models in the settings: probe candidates and pin the pick
cheap-eyes bench [--suite DIR] [--models a,b] [--modes extract,schema] [--repeat N]
                 [--out FILE] [--max-usd USD] [--sort price|none]
                            run a suite with expected answers; see bench.md
```

`check-config` prints which settings file won (or `settings file: none (cheap-eyes set
writes <path>)`), the resolved read roots, the state and results directories, export
settings, retention, the models (aliases and defaults, or the pin), the price cap, the
limits (documents and URL input included), whether the key is set and where it comes
from (`env CHEAP_EYES_OPENROUTER_KEY`, `stored file <path> (from the sign-in)`, or not
set), who can open the key file and the token file (`key file:`, `token file:`: this
user only, or NOT protected with the fix; see [key storage](security.md#key-storage)),
whether the HTTP token is set,
the proxy state with its source (`env CHEAP_EYES_HTTPS_PROXY`, `env HTTPS_PROXY` or
`https_proxy in <settings file>`) and the proxy URL with its login masked, and the Node
version. It never prints a secret and makes no network call. `check-config --live` adds: OpenRouter reachable, the key's status and limit, how
many models the account allows, whether each pinned id is still usable, and the proxy
in use; it exits 1 when one of them fails.

### `cheap-eyes init`

A wizard on a terminal that prints what it found before each question:

1. the Node version and the proxy state (the `https_proxy` setting is switched on
   first, when it is set);
2. whether OpenRouter answers from this network; on HTTP 403 it asks for a proxy and
   continues through it (`--proxy URL` skips the question);
3. the key: `CHEAP_EYES_OPENROUTER_KEY` when set, otherwise a browser sign-in to
   OpenRouter that creates a key (`--no-browser`: you paste the code), or a pasted key;
   it warns when the key has no spending limit;
4. the folders (for Claude Code the default is the project folder of each session);
5. the models: the pick with the probe;
6. the client: for Claude Code it offers to run `claude mcp add` itself; for Claude
   Desktop it points to the extension; for other clients it prints the JSON block; for
   HTTP the `serve` command;
7. the `check-config --live` summary and a prompt to try.

It writes no secret anywhere: the key ends up only in the client's own settings.
Without a terminal it needs `--yes` and the answers as flags.

## The OpenRouter key

The key in force, first source wins:

1. the environment variable `CHEAP_EYES_OPENROUTER_KEY` (also the key field of the
   Claude Desktop extension, the `openrouter_key` option of the Home Assistant app);
   empty or an unfilled extension field counts as not set;
2. `<state directory>/openrouter-key`, written by a finished sign-in: from the chat on
   a local server, or `cheap-eyes login` (see
   [sign-in from the chat](installation.md#sign-in-from-the-chat)).

The file holds the key on one line, readable by your user only: mode 0600 on macOS and
Linux; on Windows no inherited access, full control for your user and SYSTEM (see
[key storage](security.md#key-storage)). `check-config` shows who can open it on its
`key file:` line, with the fix when it is not protected. The key is never read from the
settings file; `cheap-eyes set` refuses it. `eyes_stats` shows `key source: env
CHEAP_EYES_OPENROUTER_KEY`, `stored file <path> (from the sign-in)` or `none`;
`check-config` shows the same on its `openrouter key:` line. Neither shows the key.
`cheap-eyes logout` deletes the file and prints the link to the key's page on
openrouter.ai, where it can be revoked; deleting the file by hand works too.

## Where files live

| | Windows | Linux / macOS | Docker, Home Assistant |
|---|---|---|---|
| Settings file | `%APPDATA%\cheap-eyes\config.json` | `~/.config/cheap-eyes/config.json` | none (Docker: environment variables), or written from the app options |
| State directory | `%LOCALAPPDATA%\cheap-eyes` | `~/.local/state/cheap-eyes` | `/data` |

The state directory holds `results/`, the usage log `usage.jsonl`, the export manifest
`exports.jsonl`, the picked models `models.json`, the HTTP token `token` and the key of
the sign-in `openrouter-key`; it is created on start. What each holds is in
[results](results.md).
