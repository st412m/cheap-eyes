# cheap-eyes

**Cheap eyes for an expensive agent.**

An AI agent's context is expensive. When it reads a big log, a long doc, a web page or a
whole code tree, it burns that context on lines it mostly doesn't need. cheap-eyes is
an MCP server that hands the reading to a cheap model. It then checks every line of that
model's answer against the source, so the agent gets back a short answer it can trust.

## What it looks like

A real header from the server (trimmed), with a stubbed model answer. The agent asked
for every ERROR line after 08:10 in an app log, plus the traceback that follows it:

```text
eyes_run result: 2026-09-26_152246-extract-889090
model: alias fast -> qwen/qwen3.6-35b-a3b (used: qwen/qwen3.6-35b-a3b)
tokens in 412 / out 96; cost $0.000080; 2 ms
check (extract): refs ok 4 / bad 1 — ok 4, ok~ 0, partial 0, not-in-input 0
  L9 [bad] text differs from the source line
--- untrusted model output ---
L3| 2026-09-20 08:14:09.031 ERROR [sync] upload failed: timeout after 30 s
L4| 2026-09-20 08:14:09.032 Traceback (most recent call last):
L6| TimeoutError: timed out
L8| 2026-09-20 08:15:31.550 ERROR [sync] upload failed: HTTP 503 from api.example.com
L9| 2026-09-20 08:16:00.000 ERROR [sync] retry 2/3 failed
--- end ---
```

The model quoted five lines. In the real log, line 9 says `INFO [sync] retry 2/3 ok`,
so the model made up an error. The check compared each quote with the source line and
flagged L9 as `bad`. The agent sees that before it relies on the answer.

## Why you can trust the answer

- **The model has no tools.** It can't open files, browse or call anything. It sees
  only the numbered lines cheap-eyes chose to send.
- **Secret masking runs before each model call.** It covers passwords in settings
  and command lines, API keys, service tokens, cookies, webhook URLs and signed URL
  signatures in the input and task. Patterns catch only recognized forms.
  [Secret masking](https://github.com/st412m/cheap-eyes/blob/main/docs/security.md#secret-masking)
- **Only Zero Data Retention providers.** Those are providers that don't store your
  prompts. cheap-eyes talks only to OpenRouter and asks for them on every call.
- **Every quote and line reference is checked mechanically** against the lines that
  were sent. Wrong values and uncited claims are flagged.
- **What the check does not prove:** that the answer is complete or relevant. It
  proves what was quoted is real, not that nothing was missed.

## Requirements

- **An OpenRouter account with credits.** cheap-eyes calls models through your
  OpenRouter key. A local server without a key signs you in from the chat on first use
  ([below](#first-run-sign-in-from-the-chat)); in a terminal, `cheap-eyes login` (stores
  the key) and `cheap-eyes init` (hands it to your client) sign you in. Give the key
  a spending limit on openrouter.ai: that is the real ceiling.
- **A proxy, only where OpenRouter refuses your network.** OpenRouter answers HTTP 403
  to some regions; then the calls need a proxy in another region. The local install
  takes it with `-Proxy <url>` / `--proxy <url>`, or later with
  `cheap-eyes set https_proxy <url>`; `init`, the extension and the Home Assistant app
  ask for it.
- **A TLS reverse proxy, only for claude.ai.** claude.ai reaches servers on the
  internet only, so it needs the HTTP mode behind your own TLS proxy. Claude Code,
  Claude Desktop and other local clients need nothing of the kind.

| | |
|---|---|
| Runtime | Node.js ≥ 22.21 (the [local install](#local-install) downloads it when yours is missing or older; Claude Desktop runs the extension on its own Node.js), or Docker, or Home Assistant OS / Supervised |
| Architecture (Home Assistant app, Docker image) | amd64, aarch64 |
| Network | outbound HTTPS to `openrouter.ai`, and to the web pages you name in a job |
| Disk | about 66 MB without optional dependencies, including 38 MB of `pdfjs-dist` with its CMaps and fonts; the optional `@napi-rs/canvas` native package adds about 32–39 MB on Linux and Windows x64. Text extraction works with `npm install --omit=optional`, as used by the extension and the images. |

## Installation

No settings file, no model ids, no token to make by hand: the server picks and pins its
models on the first job, and the HTTP mode generates its own token.

### Remote or local

A cheap-eyes server reads files only on the machine it runs on. A **remote** server (the
Home Assistant app, the Docker image on another machine, `serve --http` for claude.ai)
reads the files of its own machine, and web pages; it cannot open a path on your
computer, and nothing is uploaded to it. For files on **your computer**, install
cheap-eyes **locally**: your client (Claude Code, Codex, Claude Desktop, Cursor) starts
it on your computer. Both can be connected at once. When a client already has the
remote server under the name `cheap-eyes`, the [local install](#local-install) leaves it
as it is and adds itself next to it as `cheap-eyes-local`; uninstalling removes only
`cheap-eyes-local`. Each server tells the agent where it reads files: the local one
"reads files on this computer", the remote one "reads files on the
server only, not on the client's machine".

### Local install

One command sets everything up. It uses your Node.js when it is 22.21 or newer, and
otherwise downloads the current Node.js LTS from nodejs.org into the cheap-eyes folder,
checked against the release's SHA-256 sums. It installs cheap-eyes from npm into the
same folder. Then it adds the server to Claude Code, Codex and Cursor, each only if it
is on this computer. Claude Desktop is not set up by the installer: it gets the
[extension](#claude-desktop-the-extension) instead. No admin rights, no change to your
PATH, no key to paste: the first tool call signs you in to OpenRouter from the chat
([below](#first-run-sign-in-from-the-chat)).

Windows, in PowerShell:

```powershell
irm https://raw.githubusercontent.com/st412m/cheap-eyes/main/install/install.ps1 | iex
```

macOS and Linux, in a terminal:

```sh
curl -fsSL https://raw.githubusercontent.com/st412m/cheap-eyes/main/install/install.sh | sh
```

It prints the Node.js it used, the install folder and what it did in each client. Then
restart the client and ask it to use cheap-eyes. Run the same command again to update
cheap-eyes, and the downloaded Node.js with it.

Where OpenRouter refuses your network (HTTP 403 "Access denied by security policy"),
give the proxy to the installer; it stores it in the settings file as `https_proxy`:

```powershell
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/st412m/cheap-eyes/main/install/install.ps1))) -Proxy http://host:port
```

```sh
curl -fsSL https://raw.githubusercontent.com/st412m/cheap-eyes/main/install/install.sh | sh -s -- --proxy http://host:port
```

Or set it after the install with `<install folder>/cheap-eyes set https_proxy http://host:port`
(`http://<USER>:<PASS>@host:port` when the proxy needs a login), then restart the client.

**Which folders it reads.** A server started by Claude Code or Codex reads the project
folder of the session; files elsewhere (a log in `%TEMP%`, a folder of documents) are
refused with *outside read roots*, and the refusal names the command that adds the
folder. Add folders at install time with `-ReadRoots C:\Logs,D:\Docs` (Windows) or
`--read-roots /var/log/app --read-roots ~/docs` (macOS, Linux; repeat for more), or later:

```sh
<install folder>/cheap-eyes set read_roots --add /var/log/app
<install folder>/cheap-eyes set read_roots --remove /var/log/app
```

Then restart the client. Once `read_roots` is set, only those folders are read: add the
project folder too if it should stay readable.

**Without a terminal**, download the launcher with the download button on its page and
double-click it. It runs the installer in a window that stays open at the end.

- **Windows:** [`install.cmd`](https://github.com/st412m/cheap-eyes/blob/main/install/install.cmd).
  For a downloaded file, Windows first shows *Windows protected your PC* (SmartScreen):
  click **More info**, then **Run anyway**. Or it shows *Open File – Security Warning*:
  click **Run**.
- **macOS:** [`install.command`](https://github.com/st412m/cheap-eyes/blob/main/install/install.command).
  The first time, macOS refuses to open it (*Apple could not verify "install.command"…*,
  Gatekeeper): click **Done**, then open **System Settings → Privacy & Security**, find
  *"install.command" was blocked*, click **Open Anyway** and confirm. If macOS says you
  do not have permission to open it, the download lost its executable bit: run
  `chmod +x ~/Downloads/install.command` once, or use the one-line command above.

What it changes:

- **The install folder:** `%LOCALAPPDATA%\Programs\cheap-eyes` on Windows,
  `~/.local/share/cheap-eyes` on macOS and Linux. It holds cheap-eyes, and Node.js when
  that was downloaded.
- **The client entries:** Claude Code through `claude mcp add --scope user`, Codex
  through `codex mcp add` or `~/.codex/config.toml`, and Cursor in `~/.cursor/mcp.json`.
  The command in each entry uses absolute paths, because apps do not always see your
  shell's PATH. Only the `cheap-eyes` entry (or `cheap-eyes-local`, next to a remote
  `cheap-eyes`) is touched, and a file is copied to `<file>.cheap-eyes.bak` before it is
  changed.
- **Claude Desktop:** never registered; the installer says *skipped: install the
  cheap-eyes extension (.mcpb) instead* with the download link. An entry that an
  earlier version of this installer put into `claude_desktop_config.json` (a
  `cheap-eyes` or `cheap-eyes-local` server whose command points into the install
  folder) is removed on install, update and uninstall, after a copy to
  `claude_desktop_config.json.cheap-eyes.bak`; other servers and the app's own settings
  in that file are kept as they are.
- **The settings file**, only with `-Proxy` / `--proxy`: `https_proxy` is written there.

To uninstall, run `install.cmd uninstall` on Windows. On macOS and Linux, run
`curl -fsSL https://raw.githubusercontent.com/st412m/cheap-eyes/main/install/install.sh | sh -s -- --uninstall`.
That removes the entries this install added and the install folder. Add `purge`
(`--purge`) to also delete the state folder with the stored OpenRouter key. The key
itself stays in your OpenRouter account until you revoke it there. Every detail:
[install scripts](https://github.com/st412m/cheap-eyes/blob/main/docs/installation.md#install-scripts).

### Manual install without scripts

1. Install Node.js 22.21 or newer (the LTS from [nodejs.org](https://nodejs.org/)).
2. Install cheap-eyes into a folder of your choice:
   `npm install --prefix ~/.local/share/cheap-eyes cheap-eyes`.
3. Find the two absolute paths the client needs: Node.js (`node -p process.execPath`)
   and `<folder>/node_modules/cheap-eyes/src/cli.js`.
4. Add the server to each client, with your paths in place of the examples.

Claude Code:

```sh
claude mcp add --scope user cheap-eyes -- /usr/local/bin/node /home/me/.local/share/cheap-eyes/node_modules/cheap-eyes/src/cli.js
```

Codex (`codex mcp add cheap-eyes -- <node> <cli.js>` does the same):

```toml
# ~/.codex/config.toml
[mcp_servers.cheap-eyes]
command = "/usr/local/bin/node"
args = ["/home/me/.local/share/cheap-eyes/node_modules/cheap-eyes/src/cli.js"]
```

Cursor, in `~/.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "cheap-eyes": {
      "command": "C:\\Program Files\\nodejs\\node.exe",
      "args": [
        "C:\\Users\\me\\AppData\\Local\\Programs\\cheap-eyes\\node_modules\\cheap-eyes\\src\\cli.js"
      ]
    }
  }
}
```

Claude Desktop: use the [extension](#claude-desktop-the-extension), not a block in
`claude_desktop_config.json`.

### Claude Desktop: the extension

Claude Desktop runs cheap-eyes as an extension, on its own Node.js; the install scripts
do not set it up.

1. Download `cheap-eyes-<version>.mcpb` from the
   [latest release](https://github.com/st412m/cheap-eyes/releases/latest).
2. In Claude Desktop open **Settings → Desktop app → Extensions** and drag the `.mcpb`
   file into the window (or open **Advanced settings** and install it from the file).
   Double-clicking the file works only where `.mcpb` files are associated with Claude
   Desktop.
3. Fill in its settings and save. **Folders to read** is required (the form cannot be
   saved without one); the OpenRouter key is optional (leave it empty to sign in from
   the chat), and so are the **Proxy** field (empty unless OpenRouter refuses your
   network) and the two **Price cap** fields
   ([without a price cap](https://github.com/st412m/cheap-eyes/blob/main/docs/configuration.md#without-a-price-cap)).

If the settings dialog was closed with **Cancel**, the extension is installed but stays
disabled until **Folders to read** is set: open **Settings → Desktop app → Extensions**,
click cheap-eyes, then **Configure**, add a folder, save, and switch it on.

### Other ways

**Claude Code with `init`.** Run this in a terminal and answer the questions:

```sh
npx -y cheap-eyes init
```

It checks the network (and asks for a proxy where needed), signs you in to OpenRouter
in the browser or takes a key, picks the models and runs `claude mcp add` for you. Then
ask: *"Use eyes_run to list every TODO in the markdown files of this project, with the
line it's on."*

**Home Assistant.** Add this repository, install **cheap-eyes**, set `openrouter_key`,
start it, and copy the connector path from the log (or the token from the
Configuration tab):

[![Open your Home Assistant instance and show the add app repository dialog with a specific repository URL pre-filled.](https://my.home-assistant.io/badges/supervisor_add_addon_repository.svg)](https://my.home-assistant.io/redirect/supervisor_add_addon_repository/?repository_url=https%3A%2F%2Fgithub.com%2Fst412m%2Fcheap-eyes)

Or by hand: **Settings → Apps → App Store → ⋮ → Repositories → + Add**, paste
`https://github.com/st412m/cheap-eyes`. Home Assistant called apps *add-ons* before
2026.2. Options: [app documentation](https://github.com/st412m/cheap-eyes/blob/main/ha-addon/cheap_eyes/DOCS.md).

**Docker.** `ghcr.io/st412m/cheap-eyes` serves the HTTP mode on port 3400; the key goes
in the environment, folders are mounted under `/input`, and the log shows the connector
path once:

```sh
docker run -d --name cheap-eyes -p 127.0.0.1:3400:3400 -e CHEAP_EYES_OPENROUTER_KEY=<OPENROUTER_KEY> -v cheap-eyes-data:/data -v /home/me/notes:/input/notes:ro ghcr.io/st412m/cheap-eyes:0.5.0
```

`compose.example.yaml` is the same for Compose.

**Other MCP clients.** A stdio server started as `npx -y cheap-eyes <folder>...`, with
`CHEAP_EYES_OPENROUTER_KEY` in its environment or with the sign-in from the chat;
`npx -y cheap-eyes init --client other` prints the JSON block.

**claude.ai.** Honestly: it needs the HTTP mode (`cheap-eyes serve --http`, the Docker
image or the Home Assistant app) behind your own reverse proxy that terminates TLS, and
then `https://<host>/private_<token>/mcp` as a custom connector (see
[Connecting to claude.ai](#connecting-to-claudeai)).

### First run: sign in from the chat

A local server (stdio: Claude Code, Codex, the Claude Desktop extension, other local
clients) that has no OpenRouter key does not fail on the first `eyes_run` or
`eyes_stats`: it answers at once with a sign-in link for the assistant to show you.
Open it, sign in to OpenRouter and approve; OpenRouter creates a key labelled
`cheap-eyes` for this computer, and cheap-eyes stores it in its state folder (readable
by your user only). The browser tab then says what happened: *Signed in — key stored*,
or *Sign-in failed: <reason>; go back to the chat*. Then ask again. That key has no
spending limit (OpenRouter's sign-in cannot set one), and the browser tab, the next answer
and `cheap-eyes login` say so: set one at openrouter.ai -> Keys -> cheap-eyes. The link works for
10 minutes; a later call gets a new one, and when the last sign-in failed, that answer
starts with one line saying why.

Before it gives a link, the server makes one cheap request to OpenRouter. When
OpenRouter refuses this network (HTTP 403 "Access denied by security policy", some
regions are blocked), there is no link, since the key exchange after the sign-in would
be refused too: the answer says how to set a proxy for this install
(`cheap-eyes set https_proxy http://host:port`, then restart the client). A key in
`CHEAP_EYES_OPENROUTER_KEY` always wins over the stored one. `cheap-eyes logout`
deletes the stored key (revoke it on openrouter.ai too); `cheap-eyes login` signs in from
a terminal (`--no-browser`: paste the code, for a machine you reach over SSH). An HTTP
server (Docker, Home Assistant, `serve --http`) never does this: it uses the key of
whoever runs it.

Every way in detail, the HTTP mode and the proxy:
[installation](https://github.com/st412m/cheap-eyes/blob/main/docs/installation.md).

## Configuration

Everything works without a file. A stdio server reads the project folder (refused when
it is the home folder or a drive root), the models are picked on the first job, the
daily budget is $1. For the rest, `cheap-eyes set` writes the settings file:

```sh
npx -y cheap-eyes set read_roots /home/me/notes /home/me/logs
npx -y cheap-eyes set daily_budget_usd 2
npx -y cheap-eyes check-config
```

`check-config` prints every value in force and where it came from (the file, an
environment variable, the arguments, a default). The key comes from the env var
`CHEAP_EYES_OPENROUTER_KEY` or from the sign-in, which stores it in the state folder;
never from the settings file. `cheap-eyes set https_proxy http://host:port` stores a
proxy for OpenRouter (`set https_proxy ""` removes it); `HTTPS_PROXY` or
`CHEAP_EYES_HTTPS_PROXY` in the environment take precedence, and `check-config` shows
which one is in force, with any login masked. Every field, variable and file location:
[configuration](https://github.com/st412m/cheap-eyes/blob/main/docs/configuration.md).

## Connecting to claude.ai

Run the HTTP server (or the Home Assistant app) and publish it through a reverse proxy
that terminates TLS. The endpoint is:

```text
https://<your-host>/private_<your-token>/mcp
```

Add it in **claude.ai → Settings → Connectors → Add custom connector**. A wrong path
gets a bare 404, and there is no OAuth by design. See
[security](https://github.com/st412m/cheap-eyes/blob/main/docs/security.md#http-mode).

## Using it

You talk to your agent as usual. It calls cheap-eyes when a job fits. Pick the mode by
what you want back:

- **extract** when you need exact lines: errors in a log, a config value, every
  mention of something. Invented lines are flagged.
- **draft** when you want notes or a summary. Every line must cite its source lines.
  Values that aren't in those lines, and lines with no citation, are flagged.
- **edits** when you want fixes proposed. You get JSON edits whose old text is checked
  against the file. cheap-eyes never applies them.
- **schema** when you want fields filled: a JSON schema in, the same JSON out with a
  line ref and a verbatim quote for every value. Conflicting values are reported, not
  resolved.
- **grep** when you know the exact pattern: matching windows, no model, $0.

Files can be text, HTML, PDF (with a text layer), Word (DOCX, DOC), RTF, PowerPoint
(PPTX, PPT), OpenDocument text and presentations (ODT, ODP), EPUB, FB2 and mail (EML,
MSG, attachments included), or an `http(s)` URL that the server fetches itself.
Spreadsheets and scans are refused with the reason. Refs name the page, slide, chapter
or attachment of a line: `L40 (slide 3)`, `L12 (attachment: offer.pdf, p.2)`
([formats](https://github.com/st412m/cheap-eyes/blob/main/docs/formats.md)).

Prompts you might type (the files must lie inside your `read_roots`):

- *"Use eyes_run to pull every ERROR from /var/log/app/app.log since 08:00 today, with
  the tracebacks."*
- *"Have cheap-eyes draft a summary of /home/me/notes/deploy.md: versions, ports,
  backup times."*
- *"Use eyes_run in edits mode to fix the dead links in /home/me/notes/\*.md."*
- *"Use eyes_run in schema mode on /home/me/docs/tender.pdf: customer, maximum price,
  deadline, and the list of items with quantities."*

Ask to "show the lines around each quote" to get masked extract context with
`eyes_result` and `around`. See what each mode verifies in
[checks](https://github.com/st412m/cheap-eyes/blob/main/docs/checks.md).

## When to use cheap-eyes and when grep

cheap-eyes pays off for **reading by meaning over large text**: logs, archives, long
documents, web pages, "everything about X", chronologies. For **exact lookups** — a key,
which blocks contain X, a list by a field, a value in a table — and for files under
about 30 KB, grep, a ranged read or code is cheaper and more reliable. That is why
spreadsheets are not read at all.

On 2026-12-23, with 180 KB chunks, price routing, reasoning off and a price cap of
$1 input / $4 output per million tokens:

- In an 887 KB log archive, for "everything about power supply and outages",
  `deepseek/deepseek-v4.1-flash` found 97 and 100 of 100 expected lines in two
  runs, with two lines outside the expected and allowed sets in each. The first
  run cost about $0.03 and the second cost less with provider caching. The
  answers were about 16,000 tokens each, compared with about 230,000 for the file.
  `qwen/qwen3.6-35b-a3b` found 76 of 100 in one run.
- In an 892 KB source file, DeepSeek found 43 to 70 of 80 lines with a `throw`
  statement across five runs. Use grep for exact patterns like this.

These are a few runs on one file of each kind. Results vary by model and file.
On 2026-09-30 a structural task over Home Assistant automations ("who sends to
Telegram") gave 41% precision with a green check. A real line can still be irrelevant.

A snippet for `CLAUDE.md` or your Claude settings:

```
Reading by meaning over large text (logs, archives, long documents, web pages, "everything about X") → cheap-eyes eyes_run (extract/draft; fields → schema). Exact values, structure, small files (< ~30 KB) → grep / ranged read (no model: eyes_run mode grep). Verify any value from cheap-eyes against the source (eyes_result source) before relying on it.
```

To compare models on your own documents, run
[`cheap-eyes bench`](https://github.com/st412m/cheap-eyes/blob/main/docs/bench.md).

## Tools

- `eyes_run` — does the job and returns a short, checked header.
- `eyes_result` — pages or greps a result, reads the check report or saved source,
  shows masked quote context with `around`, or cancels a running job.
- `eyes_stats` — spending, key status and skipped model IDs with reasons. Set
  `models: true` for the model table and paid prices by model and provider.

Inputs and outputs: [tools](https://github.com/st412m/cheap-eyes/blob/main/docs/tools.md).

## Models and cost

No model id is written in code. When you name none, the server picks them on the first
job: it takes the cheapest Zero Data Retention models your account allows within a
price cap (in $1 / out $4 per 1M tokens unless you set one), gives each a built-in test
job, and pins the two that pass first. **That proves a model works here, not that it
reads best:** the cheapest model that passes wins, and free variants are not picked.
To choose by quality, compare models on your own documents with
[`cheap-eyes bench`](https://github.com/st412m/cheap-eyes/blob/main/docs/bench.md), then
name one:

```sh
cheap-eyes models --candidates
cheap-eyes set models.fast <id>
cheap-eyes set defaults.extract fast
```

`models --candidates` lists cheap Zero Data Retention models and shows how well each
model in use passed its checks on your own jobs. If your OpenRouter account's
Guardrails don't allow a model, cheap-eyes skips it and marks it `blocked by account`.
Allow it at openrouter.ai → Guardrails if you want it used.

**Price cap.** `max_price_usd_per_mtok` has no default. Without it, a model you name runs
on any of its ZDR endpoints at that endpoint's price, and the daily budget reserves at the
model's most expensive ZDR price; picked models still use the built-in in $1 / out $4.
`eyes_stats` and every uncapped `eyes_run` header say so. To set a cap (USD per 1M input
and output tokens):

```sh
cheap-eyes set max_price_usd_per_mtok 0.5 2
```

With cheap models a job costs fractions of a cent. Your key's own daily limit on
OpenRouter is the real ceiling. On top of that, `daily_budget_usd` (default $1 a day)
stops calls before they would go over, and a job whose expected cost is above
`confirm_over_usd` (default $0.25) is refused with the estimate until the agent repeats
it with `confirm: true`. `dry_run` shows the estimate, using the filtered input size
to estimate extract output. A timeout moves the chunk to an eligible fallback if
available, and its estimated prompt cost counts toward the daily budget.
`eyes_stats {models: true}` reports the blended paid price per million tokens.
[models and spending](https://github.com/st412m/cheap-eyes/blob/main/docs/models.md).

## Limitations

- **The check proves quotes are real, not that the answer is complete.** A relevant
  line the model skipped is not flagged.
- **No OCR.** Scanned PDFs are refused with the reason; layout and images are lost in
  extraction.
- **No spreadsheets.** Excel and OpenDocument spreadsheets are refused: questions about
  a table are exact lookups, which grep or code answers and a model reading the table
  as text gets wrong.
- **Size caps.** A plain text file is read as a stream up to 1 GiB (`max_scan_bytes`),
  with `grep`, `time` and `#L` applied while reading; what goes to the model is capped
  at 5 MB after filtering (`max_job_bytes`) and 200 files. A document over 50 MB raw
  (`max_doc_bytes`), its extracted text over 2 MB (`max_file_bytes`) and a page or
  document URL over 10 MB are refused likewise, never truncated; a URL served as plain
  text is streamed like a file. See
  [file size limits](https://github.com/st412m/cheap-eyes/blob/main/docs/configuration.md#file-size-limits).
- **Chunks are read separately.** The model can miss connections between distant
  lines. For extract, adjust
  [`max_extract_chunk_bytes`](https://github.com/st412m/cheap-eyes/blob/main/docs/configuration.md#extract-chunk-size).
- **No reduce pass for `draft`.** With several chunks, each chunk's notes come back
  under their own header.
- **The hook covers Claude Code's `Read` tool only.** Shell commands are not
  intercepted.

## Troubleshooting

- **The installer stops or skips a client.** The last line says why: nodejs.org not
  reachable, a checksum mismatch, a client not found. Claude Desktop is always skipped:
  it takes the [extension](#claude-desktop-the-extension). See
  [the install scripts](https://github.com/st412m/cheap-eyes/blob/main/docs/troubleshooting.md#the-install-script-stops-or-skips-a-client).
- **OpenRouter answers 403 "Access denied by security policy".** OpenRouter refuses
  some regions; route the calls through a proxy. For a local install:
  `cheap-eyes set https_proxy http://host:port`, then restart the client. The refusal
  names where to set it in your setup
  ([details](https://github.com/st412m/cheap-eyes/blob/main/docs/troubleshooting.md#openrouter-answers-403-access-denied-by-security-policy)).
- **Every tool call answers with a settings error.** The server started in its setup
  state because a setting cannot be used; the message names the setting and the fix.
- **No model passes the pick.** The refusal names each tried id and why; allow more
  models at openrouter.ai → Guardrails, raise the price cap, or name a model with
  `cheap-eyes set models.<alias> <id>`.
- **A model is `blocked by account`.** Allow it at openrouter.ai → Guardrails, or put
  another id in the alias.
- **The client shows old tools after an update.** Refresh the connector's tool list
  and start a new chat.

More: [troubleshooting](https://github.com/st412m/cheap-eyes/blob/main/docs/troubleshooting.md).

## Security

- The model gets no tools; everything it returns is framed as untrusted output.
- Only files inside `read_roots` are read, after resolving symlinks; `.env*`, keys,
  `secrets.yaml`, databases and `.git` are always refused.
- Model calls go only to `openrouter.ai`, with Zero Data Retention required.
- URLs in a job are fetched by the server with private and local addresses refused,
  also against DNS rebinding.
- The server writes nowhere outside its own state folder unless you opt into export.
  The key of the sign-in and the HTTP token are readable by your user only (mode 0600;
  on Windows an access list for your user and SYSTEM, set with `icacls`) and never
  shown.
- A stdio server reads the project folder by default, never the home folder or a
  drive root.
- In HTTP mode the token works as a password. It needs at least 32 characters; a
  generated one is printed once and by `cheap-eyes token`, never in request logs,
  errors or results. Put TLS in front. Request bodies over 1 MiB are refused.

More: [security](https://github.com/st412m/cheap-eyes/blob/main/docs/security.md).

## Privacy

No telemetry, no account of its own, nothing sent to the authors. Your masked file text
and task go to OpenRouter under your own key, with Zero Data Retention required in every
request; pages you name are fetched by the server. Results and source copies stay in the
local state folder and are deleted after `results_retention_days`; the usage log holds
no content. Details:
[PRIVACY.md](https://github.com/st412m/cheap-eyes/blob/main/PRIVACY.md).

## Links

- [Documentation](https://github.com/st412m/cheap-eyes/tree/main/docs) —
  [installation](https://github.com/st412m/cheap-eyes/blob/main/docs/installation.md),
  [configuration](https://github.com/st412m/cheap-eyes/blob/main/docs/configuration.md),
  [tools](https://github.com/st412m/cheap-eyes/blob/main/docs/tools.md),
  [checks](https://github.com/st412m/cheap-eyes/blob/main/docs/checks.md),
  [models and spending](https://github.com/st412m/cheap-eyes/blob/main/docs/models.md),
  [results](https://github.com/st412m/cheap-eyes/blob/main/docs/results.md),
  [security](https://github.com/st412m/cheap-eyes/blob/main/docs/security.md),
  [hook](https://github.com/st412m/cheap-eyes/blob/main/docs/hook.md),
  [formats](https://github.com/st412m/cheap-eyes/blob/main/docs/formats.md),
  [bench](https://github.com/st412m/cheap-eyes/blob/main/docs/bench.md),
  [troubleshooting](https://github.com/st412m/cheap-eyes/blob/main/docs/troubleshooting.md),
  [internals](https://github.com/st412m/cheap-eyes/blob/main/docs/internals.md)
- [Home Assistant app](https://github.com/st412m/cheap-eyes/blob/main/ha-addon/cheap_eyes/DOCS.md)
- [Changelog](https://github.com/st412m/cheap-eyes/blob/main/CHANGELOG.md)
- [Privacy policy](https://github.com/st412m/cheap-eyes/blob/main/PRIVACY.md)

## Prior art

Both MIT-licensed; cheap-eyes is written from scratch (see `NOTICE`).

- [BardyLaw/claude-worker-delegation](https://github.com/BardyLaw/claude-worker-delegation)
  — the server reads files by path, short preview, usage log, daily budget, PreToolUse
  hook. cheap-eyes adds what it lacked: a `realpath` path guard, refusal instead of
  silent truncation, masking, line numbers and checking the output.
- [aashahin/claude-opencode-delegate](https://github.com/aashahin/claude-opencode-delegate)
  — async task registry, compact status header.

## License

[MIT](https://github.com/st412m/cheap-eyes/blob/main/LICENSE) — by st412m.
