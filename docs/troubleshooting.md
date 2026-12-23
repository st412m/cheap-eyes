# Troubleshooting

Symptoms seen in real use and what they mean: the install scripts, refusals from
OpenRouter, a missing key, a server in its setup state, missing read roots, the model
pick, blocked models, a connector that gets 404, a stale tool list, budget refusals,
files too large, documents that yield no text, and refused URLs. Start here when a
call fails or a client misbehaves. Every refusal that names a setting ends with what
to do in your setup: the extension settings in Claude Desktop, the app options in Home
Assistant, the environment of the Docker container, an environment variable, the
client's arguments, or `cheap-eyes set`. Size refusals name the limit to raise instead (see
[a file or a job is refused as too large](#a-file-or-a-job-is-refused-as-too-large)).

## OpenRouter answers 403 "Access denied by security policy"

OpenRouter refuses requests from some regions. Its answer is HTTP 403 with the body
`{"success": false, "error": "Access denied by security policy."}`, also for the key
exchange at the end of a sign-in. Any such 403, on any call, reads *HTTP 403 (Access
denied by security policy.): OpenRouter refuses requests from this network (some
regions are blocked). A proxy is needed:* followed by where to set one here:

- local install (stdio server, `cheap-eyes login`, `init`): *set a proxy for this
  install with `cheap-eyes set https_proxy http://host:port` (a proxy in a region
  OpenRouter serves; `http://<USER>:<PASS>@host:port` when it needs a login), then
  restart the server (over stdio: restart the client, such as Claude Code, Codex or
  Claude Desktop); or set `HTTPS_PROXY=<proxy URL>` and NODE_USE_ENV_PROXY=1 in the
  environment of the server and restart it*. For an install made by the install scripts the command is the
  installed launcher with its full path. The installer takes the same proxy with
  `-Proxy <url>` / `--proxy <url>`;
- Claude Desktop extension: *fill the Proxy field in the extension settings in Claude
  Desktop*;
- Home Assistant app: *fill the https_proxy option in the app options in Home
  Assistant*;
- Docker: *set HTTPS_PROXY=<proxy URL> and NODE_USE_ENV_PROXY=1 in the environment of
  the container*;
- `serve --http`: *set HTTPS_PROXY=<proxy URL> and NODE_USE_ENV_PROXY=1 in the
  environment of the server*, or, when `HTTPS_PROXY` is set but Node ignores it, *the
  proxy is not in use: …* with the reason.

With a proxy already in use the text says that proxy is refused too (for the
`https_proxy` setting: *the proxy in the https_proxy setting (http://host:port) is
refused too: put a proxy in another region there …*): use one in another region. The
error shows up in the failing call: the `eyes_run` error, or `models: unavailable (…)`
and `key: status unavailable (…)` in `eyes_stats`.

**During the sign-in.** Before it gives a sign-in link, a local server without a key
makes one unauthenticated request; when that gets the 403, there is no link (the key
exchange would be refused too) and the answer gives the advice above, ending with
*Tell the user this; once the proxy is set and the server restarted, ask again and the
sign-in link comes.* `cheap-eyes login` stops the same way with *cheap-eyes: no sign-in
link: …*. When the 403 comes only at the key exchange, the browser tab says *Sign-in
failed: POST /auth/keys: HTTP 403 (Access denied by security policy.): …; go back to the
chat*, and the next `eyes_run` or `eyes_stats` starts with *The last OpenRouter sign-in
did not finish: …*. In a terminal, `login` prints *cheap-eyes: sign-in not finished: …*.

**After setting the proxy**, restart the client (it starts the stdio server again) and
run `cheap-eyes check-config`: its proxy line names where the proxy came from, with the
login masked, such as `HTTPS_PROXY set (from https_proxy in …config.json, switched on in
this process): http://***:***@proxy.example.com:3128`. `check-config --live` also tries
OpenRouter through it. See
[proxy](installation.md#proxy).

## The proxy of the extension could not be switched on

Every tool call answers *the proxy in CHEAP_EYES_HTTPS_PROXY could not be switched on:*
(or *the proxy in the https_proxy setting could not be switched on:*) with the reason. On a Node without `http.setGlobalProxyFromEnv` (before 24.14) the
server starts itself again with the proxy; when that copy cannot start, or ends before
it answers, the server stays up in this state instead of exiting. Run cheap-eyes on
Node 24.14 or newer, or empty the Proxy field (`cheap-eyes set https_proxy ""` for the
setting) to connect directly. `eyes_stats` and the
start line show the Node version and the proxy state.

## "OpenRouter key is not set" or "OpenRouter sign-in needed"

The key comes from `CHEAP_EYES_OPENROUTER_KEY` (an empty value or an unfilled
placeholder counts as not set), else from the key a sign-in stored in the state folder;
`eyes_stats` (`key source:`) and `check-config` say which.

- **A local server** (stdio) with neither answers *OpenRouter sign-in needed* with a
  link: open it, sign in, then ask again (see
  [sign-in from the chat](installation.md#sign-in-from-the-chat)). If the link no longer
  works, ask again for a new one. If the browser runs on another machine, its answer
  cannot reach `localhost` here: run `cheap-eyes login --no-browser` on this computer
  (it takes the code the page shows), or set `CHEAP_EYES_OPENROUTER_KEY`. *the
  sign-in cannot start here (cannot listen on this computer's loopback address …)*
  means no loopback port could be opened: run `cheap-eyes login --no-browser` in a
  terminal or set the variable.
- **The last sign-in did not finish.** The browser tab said *Sign-in failed: <reason>*,
  and the next call starts with *The last OpenRouter sign-in did not finish: <reason>*
  before the new link. The reason is OpenRouter's answer to the key exchange; for HTTP
  403 see [above](#openrouter-answers-403-access-denied-by-security-policy). A tab that
  says *still finishing* means the exchange took over 20 seconds: the chat (or the
  terminal) gets the result.
- **No link, only proxy advice.** OpenRouter refused the request made before the link;
  see [above](#openrouter-answers-403-access-denied-by-security-policy).
- **"this key has no spending limit"**: the key made by the sign-in has none, and
  OpenRouter's sign-in cannot set one. Open openrouter.ai -> Keys, find the key
  labelled `cheap-eyes` and set a limit; `eyes_stats` stops saying it then.
- **The stored key was refused** (*the OpenRouter key stored in … was refused by
  OpenRouter (HTTP 401; revoked or deleted?)*): the key was revoked or deleted on
  openrouter.ai. Sign in again with the link in the same answer, or `cheap-eyes login`.
- **An HTTP server** (`serve --http`, Docker, Home Assistant) answers *OpenRouter key is
  not set* and names where to set it here (the container environment, the app options,
  the variable where the server is started) and `cheap-eyes init`. `eyes_stats` lists it
  first under `missing:`.

## Every tool call answers with a settings error (setup state)

A stdio server whose settings cannot be used (a broken settings file, a bad value in an
environment variable) still starts, so the client lists its tools; every call answers
*settings cannot be used:* with the error and *to fix:* with the action. `cheap-eyes
check-config` prints the same and exits 1. `serve --http` refuses to start instead, so
a supervisor or container log shows it.

## A file is refused: no read roots, or outside read roots

The read roots are the folders the server may read; by default, on stdio, the project
folder of the client. A path elsewhere is refused, for example:

```text
outside read roots: C:\Users\me\AppData\Local\Temp\big.log; read roots: C:\Users\me\project. To add its folder: run `C:\Users\me\AppData\Local\Programs\cheap-eyes\cheap-eyes.cmd set read_roots --add C:\Users\me\AppData\Local\Temp` and restart the server (over stdio: restart the client). Ask the user to add the folder; do not copy the file elsewhere to get around this.
```

- **The command** names the folder of the refused file (the base of a glob) and, for an
  install made by the install scripts, the launcher with its full path (as
  `& "<path>"` in PowerShell when the path has spaces); otherwise `cheap-eyes`. Run it, then restart the client. `--add` keeps the folders already in
  the list; `--remove <dir>` takes one out.
- **The agent is told to ask you**, not to copy the file into a folder it can read: the
  boundary is yours to move. If an agent copies files around it anyway, tell it to stop
  and add the folder.
- **Once `read_roots` is set**, the project folder is no longer read by default: add it
  too if it should stay readable.
- **Other setups** name their own way: the extension's folders in Claude Desktop, the
  environment variable `CHEAP_EYES_READ_ROOTS`, the client's arguments, a mount under
  `/input` in Docker.
- **The project folder was not taken as a default** when it is the home folder,
  contains it, or is a drive root; the text says why: open the client in a project
  folder, or name folders.
- URLs work without any read root. See
  [default read root](configuration.md#default-read-root) and
  [`cheap-eyes set`](configuration.md#cheap-eyes-set).

## `check-config` says `key file: NOT protected`

The file with the stored OpenRouter key (or `token file:`, the HTTP token) can be opened
by more than your user. On Windows the line names why (*it inherits its folder's access
list*, *also open to …*) and ends with the icacls command that fixes it; run it as
printed. Signing in again (`cheap-eyes login`) also writes the file with the right
access list. A file written by a build before this check, or where icacls failed (a file
system without access lists), shows this. On macOS and Linux the fix is `chmod 600`.
See [key storage](security.md#key-storage).

## The install script stops, or skips a client

The [install scripts](installation.md#install-scripts) print `cheap-eyes install:
<reason>` when they stop, and one line per client.

- **Node.js download or checksum.** *cannot download https://nodejs.org/dist/…* means
  nodejs.org is not reachable from here: a proxy or firewall in the way, or no network.
  Install Node.js 22.21 or newer yourself and run the script again; it then downloads
  nothing. *checksum mismatch for node-v…* means the file did not match the release's
  `SHASUMS256.txt`, and nothing was installed. That is a broken download, or a proxy
  that changes downloads. Run it again; if it repeats, download Node.js from another
  network.
- **Alpine and other musl Linux.** On x64 the script downloads the musl build of
  Node.js, which needs three libraries a base Alpine lacks.
  - *the musl build of Node needs libstdc++.so.6 libgcc_s.so.1 libatomic.so.1 …*: run
    `apk add libstdc++ libatomic` (libstdc++ brings libgcc), then run the script again.
  - *the downloaded Node does not start on this system: …*: the libraries are there but
    do not fit. Install Node.js 22.21 or newer from the system packages instead
    (Alpine 3.22 or newer: `apk add nodejs npm`); a Node on PATH is used as it is.
  - *… musl libc (Alpine) on arm64 …*: nodejs.org builds Node.js for musl only on x64.
    Use the system Node.js as above, or the [Docker image](installation.md#docker).
  - A glibc system with the `musl` package installed is still treated as glibc: the
    script asks `getconf GNU_LIBC_VERSION` first.
- **"running scripts is disabled on this system"** (Windows) comes from starting
  `install.ps1` directly: the execution policy blocks `.ps1` files. Use `install.cmd`,
  `powershell -ExecutionPolicy Bypass -File install.ps1`, or the `irm … | iex` line.
  None of them changes the policy for anything else.
- **Windows protected your PC / Apple could not verify "install.command".** SmartScreen
  and Gatekeeper ask about a downloaded file once. On Windows click **More info → Run
  anyway**; on macOS see [install scripts](installation.md#install-scripts) for
  **Open Anyway**. On macOS, *you do not have permission to open the application*
  means the download lost its executable bit: run `chmod +x ~/Downloads/install.command`.
- **npm install failed.** npm prints why above the line. Behind a proxy, npm needs it
  too (`HTTPS_PROXY`, or `npm config set https-proxy <url>`).
- **`<client>: skipped: not found`.** That client is not on this computer, as far as the
  script can tell:
  - Claude Code and Codex count only when their command (`claude`, `codex`) is on PATH
    of the shell that ran the script; Codex also counts when `~/.codex/config.toml`
    exists.
  - Cursor counts when `~/.cursor` exists.

  Add the server by hand ([manual install](installation.md#manual-install-without-scripts));
  the summary prints the JSON block when no client was found.
- **`Claude Desktop: skipped: install the cheap-eyes extension (.mcpb) instead - …`.**
  Always, by design: Claude Desktop runs cheap-eyes as the extension, on its own Node.js,
  which does not run an entry that starts another Node.js. Install the `.mcpb` from the
  link (see [Claude Desktop](installation.md#claude-desktop)). Below it, *removed this
  install's cheap-eyes entry from …claude_desktop_config.json (other entries and the
  app's settings kept; backup: ….cheap-eyes.bak)* means an earlier installer had added
  one; it is gone now, and nothing else in that file changed. *could not check … for an
  entry of this install* means the file could not be read or parsed; it is left as it
  is.
- **Claude Desktop: the extension is installed but off.** Its settings dialog was closed
  with **Cancel**, so **Folders to read** is empty. Open **Settings → Desktop app →
  Extensions**, click cheap-eyes, then **Configure**, add a folder, save, and switch it
  on.
- **`-Proxy` / `--proxy` refused.** *-Proxy: an http:// or https:// URL is needed* (or
  *--proxy: …*) stops the script before it changes anything; *-Proxy goes with an
  install, not with -Uninstall* likewise. *The proxy was not written (see above)* comes
  after the install: cheap-eyes is installed, and `cheap-eyes set` printed why above.
  Run the printed `cheap-eyes set https_proxy <url>` command again.
- **`registered as cheap-eyes-local`.** Not an error: the client's `cheap-eyes` entry is a
  remote server, so the local install sits next to it under the name `cheap-eyes-local`.
  Both stay connected; the remote one reads files on its server, the local one on this
  computer.
- **`skipped: its cheap-eyes entry is a remote server and its cheap-eyes-local entry is
  not this install's`.** Another copy of cheap-eyes (another install folder, an entry
  made by hand) already holds `cheap-eyes-local`. Both entries stay. Remove that
  `cheap-eyes-local` entry if it is stale, then run the script again.
- **`FAILED: … mcp add exited with … it was left alone`.** The script could not read the
  client's config file, so it could not see whether the name is taken, and it removes
  nothing it cannot see. If the entry there is an old local one, remove it with the
  command printed and run the script again.
- **`… is not plain JSON` / `… edit it by hand`.** A config file has comments or an entry
  in a form the script does not edit. The file stays as it is; add the entry by hand.
- **Node in use (Windows).** *Node in … is in use … keeps its version*: a running client
  holds the downloaded `node.exe`. Close the clients (Claude Desktop from the tray) and
  run the script again to update Node.js. Uninstall says *Could not delete …* for the
  same reason.
- **Uninstall: `NOT removed`.** The client's command was not found or failed; the
  install folder is kept so that uninstall can run again. Remove the entry with the
  command printed, or by hand.

## A remote server says the file is probably on your machine

*file not found on this server: <path> — the file is probably on your machine: a remote
cheap-eyes server reads only files on its own machine; …* A server reached over HTTP
(Docker, the Home Assistant app, a server on another computer) opens paths on its own
file system only. A path from your computer — a Windows path on a Linux server, or a
folder the server does not have — cannot be read there, and nothing is uploaded. Either
copy the file to a folder the server reads (a read root, e.g. `/share` of the Home
Assistant app) and give that path, give a URL, or install cheap-eyes locally next to
your client: see [local install](../README.md#local-install). Both servers can be
connected at once. A path outside the read roots gets the same advice as a possibility,
since the server does not look there. A local (stdio) server keeps the plain
`file not found` text.

## The model pick fails, or a pinned model stops working

- *no model to pick: …* No candidate fits: no ZDR text model the account allows has
  the context, the output limit and a paid endpoint within the cap. The text says when
  free variants matched (they are not picked). Allow more models at openrouter.ai →
  Guardrails, raise `max_price_usd_per_mtok`, or name a model.
- *no model passed the probe: <id>: <reason>; …* Each tried id failed the built-in test
  job (a missing line, an extra line, a cut answer, an error, 60 s passed). Name a model
  yourself: `cheap-eyes models --candidates`, then `cheap-eyes set models.<alias> <id>`.
- *models are being picked … waited 120 s.* Two servers started their first job at
  once; one waits for the other's pick, and after two minutes the waiting call is
  refused. Try again in a few minutes; the text names the lock file to delete when no
  other cheap-eyes is running.
- `model: auto re-picked: <old> -> <new> (<reason>)` in a header: the pinned ids became
  unusable and the server picked again. `cheap-eyes models --pick` picks again on
  request.

See [picked models](models.md#picked-models).

## A model is "blocked by account"

`eyes_stats {models: true}` marks an id `blocked by account`, or a call is refused with
*blocked by the account's guardrails or privacy settings — allow it at openrouter.ai →
Guardrails*. Your OpenRouter account's Guardrails (or privacy settings) don't allow
that model, even if it has ZDR endpoints. Allow it at openrouter.ai → Guardrails, or
put another id in the alias. The server skips blocked ids and uses the next id of the
alias without calling the blocked one. See
[account availability](models.md#account-availability).

## eyes_stats says "account: availability unknown (…)"

The call to `GET /api/v1/models/user` failed; the reason is in the brackets. Calls
still go ahead: no id is treated as blocked. If a model then fails with a guardrail
error, the server tries the next id of the alias. `cheap-eyes models` run without
`CHEAP_EYES_OPENROUTER_KEY` always shows this line, because the account list needs
the key.

## The settings name an unknown alias

Every value in `defaults` must be an alias defined in `models`. Otherwise the settings
are rejected and the message names the field and the alias, for example:

```text
/home/me/.config/cheap-eyes/config.json: invalid config
  field "defaults.extract": alias "fats" is not defined in models
```

A stdio server answers every call with it (setup state); `serve --http` and the Home
Assistant app stop at start. Fix the alias in the settings (or in the app's **Default
alias per mode** option). `cheap-eyes check-config` shows the same message.

## The connector gets 404

The token or the path in the connector URL is wrong. By design the server answers a
wrong path with a bare 404, with no `WWW-Authenticate` header and no OAuth discovery,
so the client never learns that a token exists. Check that the URL is exactly
`https://<host>/private_<token>/mcp`; `cheap-eyes token` prints the path in force. A
wrong bearer token on `/mcp` gets 401 instead. See [HTTP mode](security.md#http-mode).

## HTTP error lines in the log

`serve --http` (and the Home Assistant app) writes one line to stderr for every answer
with status 400 or above, except 404:

```text
cheap-eyes: http POST 400 (Bad Request: Unsupported protocol version: 1999-01-01 (supported versions: ...)) rpc tools/list MCP-Protocol-Version 1999-01-01
```

The HTTP method and status, the reason in brackets, then `rpc <method>` when the body
was parsed and `MCP-Protocol-Version <value>` when the client sent that header. The
token, the request path and the body are never logged.

A 404 (wrong path, no credentials, `/.well-known/*`) leaves no line: a server on a
public port gets scanner traffic. A connector that gets 404 with nothing in the log has
a wrong URL: see [The connector gets 404](#the-connector-gets-404).

| Line | Meaning |
|---|---|
| `401 (wrong bearer token)` | An `Authorization` header was sent to `/mcp` with a wrong token. |
| `403 (Host not local)`, `403 (Origin not local)` | Loopback bind only: the request came with a foreign `Host` or `Origin` header, for example from a reverse proxy that passes the public host name. See [HTTP mode](security.md#http-mode) for the binds. |
| `413 (request body over 1048576 bytes)` | The request body was over 1 MiB: the client sent very large tool arguments. |
| `400 (invalid JSON)` | The body was not valid JSON. |
| `400`, `406`, `415` with an SDK message | The MCP SDK refused the request: an unsupported protocol version, headers that disagree with the body, a missing `Accept` or a wrong `Content-Type`. The message names which; the client or its version is the usual cause. |
| `405 (Method not allowed.)` | A `GET` or `DELETE`: the server is stateless and offers no session stream. A client takes 405 as "not offered" and goes on with `POST`. |
| `500 (failed: ...)` or a 500 with an SDK message | An internal error; the reason names the error class or the SDK message. Please report it with the line. |

## The client shows old tools or parameters after an update

A client can keep the tool list it fetched earlier. Refresh the connector's tool list
in the client (or remove the connector and add it again), then start a new chat.

## A job is refused over budget, or the key limit is reached

- **Local budget.** The call fails with `daily budget exceeded: spent $… + reserved $…
  + this call up to $… > daily_budget_usd $…`, then where the value comes from (the
  settings file, a variable, the default) and how to change it here. The day is a UTC
  day. Raise `daily_budget_usd`, wait for the next UTC day, or pick a cheaper alias.
  See [spending](models.md#spending).
- **Key limit.** When the key's own limit on OpenRouter is used up, OpenRouter refuses
  the call and the `eyes_run` error carries its HTTP status and message (the API
  reference lists 402 for insufficient credits or quota). Raise the limit on
  openrouter.ai.

- **Confirm needed.** `confirm needed: est. cost low $… / expected $… / high $… on
  <model>; …; the expected cost is over confirm_over_usd $…` is not a budget refusal: nothing was spent and
  no result was created. Repeat the call with `"confirm": true` to run it, narrow it
  (`grep`, `time`, `#L`, `collapse`) or lower `max_tokens` to make it cheaper, or
  change `confirm_over_usd` (`null` / `off` switches it off). `confirm` does not lift
  `daily_budget_usd`. See [cost estimate and confirm](tools.md#cost-estimate-and-confirm).

In every case `eyes_stats` shows today's spend, the local budget and reservations,
the probes of the model pick, and the key's `limit`, `limit_remaining` and
`usage_daily`.

## A file or a job is refused as too large

Each size refusal names the limit it hit; nothing is ever truncated. See
[file size limits](configuration.md#file-size-limits).

| The refusal starts with | What it limits | What to do |
|---|---|---|
| `file over max_scan_bytes` | A plain text file, by its size, before it is read (default 1 GiB). | Raise `max_scan_bytes`; `grep`, `time` and `#L` then narrow what goes to the model. |
| `URL refused: <host> sent more than max_scan_bytes` | A URL served as plain text, read as a stream (default 1 GiB). | Raise `max_scan_bytes`; `grep` and `time` then narrow what goes to the model. |
| `kept text after filters over max_job_bytes` | The lines left after `grep`, `time` and `#L`, as sent to the model (default 5 MB). | Narrow the input: a `grep` pattern, a `time` window, a `#L` range, `collapse: true` for a log full of repeated lines, fewer files. Or raise `max_job_bytes`. |
| `document over max_doc_bytes (raw size, images included)` | The raw size of a PDF, Word file, presentation and the like (default 50 MB). | Raise `max_doc_bytes`, or save the text part as a smaller file. |
| `text extracted from the document over max_file_bytes` | The text extracted from a document (default 2 MB); images do not count. | Raise `max_file_bytes`, or split the document. |
| `file over max_file_bytes` | UTF-16 text, which is read whole (default 2 MB). | Raise `max_file_bytes`, or save the file as UTF-8 (then `max_scan_bytes` applies). |
| `a single line does not fit one chunk` | A line exceeds the model's chunk budget, including any required file header and document markers in `extract`. | Choose a model with a larger context and prompt limit, raise `max_context` if you capped it, or reformat the input so the line can be split. A line above `max_extract_chunk_bytes` already gets its own chunk if it fits the context budget. |

A glob skips such files and lists them in the header with the same reason. After an
upgrade from 0.3, a `max_file_bytes` you set no longer limits plain text files:
`check-config` and `eyes_stats` say so in a `note:` line.

## Plain text shows `�` or the wrong letters

Plain text is UTF-8 unless its first 64 KiB are not valid UTF-8; then it is decoded
with `text_charset_fallback` (default `windows-1251`), and the `eyes_run` header shows
`charset: windows-1251 (fallback: not valid UTF-8)`. Cases:

- Wrong letters with that line: the file is in another single-byte charset. Set it,
  e.g. `cheap-eyes set text_charset_fallback koi8-r` (`iso-8859-5`, `windows-1252`, …).
- `�` without that line: the first 64 KiB are valid UTF-8 (often plain ASCII) and the
  bad bytes come later; the check does not look further. Convert the file to UTF-8.
- `check-config` says `charset: fallback off (windows-1251 is not available in this
  Node build)`: this Node has no windows-1251 decoder; use a Node build with full ICU,
  or convert the file.

For a URL, a charset in the `Content-Type` wins. See
[charset of plain text](configuration.md#charset-of-plain-text).

## A PDF gives no text, or "no usable text layer (scanned PDF?)"

The PDF is a scan: its pages are images with no text layer, and cheap-eyes does no OCR.
A PDF whose pages average under 20 characters of text is refused; one with only some
empty pages is read, and the header lists them: `pages without text layer: 3, 7–9`.
Run the file through an OCR tool first, or give the text another way. See
[refused formats](formats.md#refused-formats).

## "unsupported format: …" or "encrypted document"

The file is a format cheap-eyes does not read (a spreadsheet, an image, an archive, an
old Office format) or needs a password to open. The format is detected from the
content, so renaming the file does not help. For a spreadsheet use grep or code;
otherwise save the file as PDF, DOCX or text. A glob skips such files and lists them in
the header. See [refused formats](formats.md#refused-formats).

## A URL is refused

The message names the reason:

- `URL refused: <host> resolves to a private, loopback or otherwise blocked address` —
  the guard refuses local and private addresses, by design; read such a page from a
  file instead.
- `port <n> … (only 80 and 443)`, `URL scheme refused`, `URL with credentials refused`.
- `content type <type> … is not read` — the server sent a type outside the allowlist
  (a PDF served as `application/octet-stream`, for example). Download it and pass the
  file.
- `sent more than max_url_bytes`, `URL timed out` — raise `max_url_bytes` or
  `url_timeout_s`. `max_url_bytes` and the whole-fetch timeout apply to pages and
  documents; plain text is limited by `max_scan_bytes` instead.
- `URL stalled: no data for <n> s (url_timeout_s)` — a plain text download stopped
  sending. A slow but steady one is not cut; raise `url_timeout_s` for a server that
  pauses longer.
- `URL input is off` — `url_input` is `false`.
- `HTTP 403 from <host> (some sites require a contact in User-Agent: set url_contact)`
  — the site refuses automated fetches without a contact. Set `url_contact`, e.g.
  `cheap-eyes set url_contact cheap-eyes@example.com`, and restart. The value is sent to
  every site the server fetches and does not need to be a real address. Without the
  hint, the site refuses the request for another reason.
- `a proxy is configured, but Node … cannot send URL fetches through it` — update Node
  to 22.21 or later (24.5 or later on 24).

See [URL fetch](security.md#url-fetch).
