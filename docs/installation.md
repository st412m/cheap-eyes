# Installation

The ways to run cheap-eyes, by where your AI lives: Claude Code, Claude Desktop, Home
Assistant, Docker, other MCP clients, claude.ai; then the HTTP mode and the proxy. Read
this when installing, or when moving from one setup to another.

- [What you need](#what-you-need)
- [Remote or local](#remote-or-local)
- [Install scripts](#install-scripts)
- [Manual install without scripts](#manual-install-without-scripts)
- [Claude Code](#claude-code)
- [Sign-in from the chat](#sign-in-from-the-chat)
- [Claude Desktop](#claude-desktop)
- [Home Assistant app](#home-assistant-app)
- [Docker](#docker)
- [Other MCP clients](#other-mcp-clients)
- [claude.ai](#claudeai)
- [HTTP mode](#http-mode)
- [Proxy](#proxy)

## What you need

- **An OpenRouter account with credits.** cheap-eyes uses your OpenRouter key: the env
  var `CHEAP_EYES_OPENROUTER_KEY` (deliberately not `OPENROUTER_API_KEY`, which other
  tools pick up), or the key a [sign-in](#sign-in-from-the-chat) stored in the state
  folder. A local server without a key signs you in from the chat on first use;
  `cheap-eyes login` and `cheap-eyes init` sign you in from a terminal.
  Give the key a **spending limit** on openrouter.ai: it is the real ceiling (see
  [spending](models.md#spending)).
- **A proxy, only where OpenRouter refuses your network.** OpenRouter answers HTTP 403
  to some regions; see [proxy](#proxy).
- Node.js ≥ 22.21 (22 LTS or 24) for npx; the [install scripts](#install-scripts)
  download it when it is missing or older; the Claude Desktop extension runs on the
  Node.js built into Claude Desktop; or Docker; or Home Assistant OS / Supervised.
- **For claude.ai only:** the HTTP mode behind your own TLS reverse proxy, reachable
  from the internet.

No settings file is needed: see [configuration](configuration.md).

## Remote or local

A server reads files only on its own machine. A remote one (the Home Assistant app,
the Docker image on another machine, `serve --http`) cannot open a path on your
computer, and nothing is uploaded to it: it answers such a path with a pointer to the
local install (see
[troubleshooting](troubleshooting.md#a-remote-server-says-the-file-is-probably-on-your-machine)).
For files on your computer, install cheap-eyes locally, with the
[install scripts](#install-scripts), [by hand](#manual-install-without-scripts), with
[`init`](#claude-code) or with the [Claude Desktop extension](#claude-desktop).

A client can have both servers. When its `cheap-eyes` entry is a remote server, the
install scripts keep it and add the local install as `cheap-eyes-local` (see step 5
below). By hand, give the two entries any two names. Each server says where it reads
files in the `instructions` of its MCP `initialize` answer, which clients pass to the
agent:

- stdio (local): *cheap-eyes over stdio: reads files on this computer, the one the client
  runs on.*
- HTTP (remote): *cheap-eyes over HTTP: reads files on the server only, not on the
  client's machine.*

## Install scripts

`install/install.ps1` (Windows) and `install/install.sh` (macOS, Linux) install
cheap-eyes for your user and add it to the MCP clients on this computer:

```powershell
irm https://raw.githubusercontent.com/st412m/cheap-eyes/main/install/install.ps1 | iex
```

```sh
curl -fsSL https://raw.githubusercontent.com/st412m/cheap-eyes/main/install/install.sh | sh
```

Where OpenRouter refuses your network, add the proxy for it (see [proxy](#proxy)):

```powershell
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/st412m/cheap-eyes/main/install/install.ps1))) -Proxy http://host:port
```

```sh
curl -fsSL https://raw.githubusercontent.com/st412m/cheap-eyes/main/install/install.sh | sh -s -- --proxy http://host:port
```

`install.cmd proxy http://host:port` and `sh install.sh --proxy http://host:port` do the
same from a downloaded copy.

Folders the server may read besides the project folder of each session: `-ReadRoots
C:\Logs,D:\Docs` (several separated by commas; `install.cmd read-roots C:\Logs`) or
`--read-roots /var/log/app` (repeat it for more). See step 6 below.

`install/install.cmd` (Windows) and `install/install.command` (macOS) do the same on a
double-click. They run the script next to them, or the published one when they were
downloaded alone, and keep the window open until you press a key. `install.cmd` starts
`powershell -NoProfile -ExecutionPolicy Bypass -File install.ps1`: Windows refuses to run
`.ps1` files by default (the execution policy), and Bypass applies to that one process
only. `irm | iex` is not affected by the policy.

What the OS shows for a downloaded launcher:

- **Windows** marks a downloaded file as coming from the internet. Double-clicked, it
  gets *Windows protected your PC* from SmartScreen (**More info → Run anyway**), or
  *Open File – Security Warning* (**Run**).
- **macOS** (Gatekeeper) refuses to open a downloaded `.command` that is not signed:
  *Apple could not verify "install.command"…*. Click **Done**, then go to **System
  Settings → Privacy & Security**, find *"install.command" was blocked*, click **Open
  Anyway** and confirm with your password. Browsers do not keep the executable bit of a
  single downloaded file. If macOS says you lack the permission to open it, run
  `chmod +x ~/Downloads/install.command` in Terminal first.

### What the scripts do

1. **Install folder:** `%LOCALAPPDATA%\Programs\cheap-eyes` on Windows,
   `~/.local/share/cheap-eyes` on macOS and Linux. Never the state folder. No admin
   rights, no change to PATH.
2. **Node.js:**
   - It uses `node` on PATH when it is 22.21 or newer. For a version manager's shell
     shim, it uses the binary the shim runs.
   - Otherwise it reads `https://nodejs.org/dist/index.json`, takes the newest LTS
     release built for this system, and downloads it: `win-x64` / `win-arm64` zip,
     `darwin-arm64` / `darwin-x64` tar.gz, `linux-x64` / `linux-arm64` tar.xz (tar.gz
     when neither `xz` nor `unxz` is there), `linux-x64-musl` on musl Linux.
   - It checks the download against `SHASUMS256.txt` of the same release and refuses
     it on a mismatch, before anything is unpacked. Then it puts it in
     `<install folder>/node`.
   - **musl Linux (Alpine).** The script tells musl from glibc this way:
     - `getconf GNU_LIBC_VERSION` answers: glibc. musl's `getconf` does not know that
       name. This check comes first, because a glibc system with the `musl` package
       also has `/lib/ld-musl-*.so.1`.
     - `ldd --version` names musl (on Alpine, `ldd` is the musl loader): musl.
     - Neither answer, but `/lib/ld-musl-*.so.1` is there: musl.

     On x64 it downloads the official `linux-x64-musl` build of the same LTS release.
     The checksum check is the same as for glibc. That build needs `libstdc++.so.6`,
     `libgcc_s.so.1` and `libatomic.so.1`, which a base Alpine does not have. The
     script checks for them before downloading and stops with
     `apk add libstdc++ libatomic` (libstdc++ brings libgcc). After unpacking it runs
     the new Node once and refuses it if it does not start. nodejs.org has no musl build
     for arm64, so on arm64 musl the script stops: install Node.js 22.21 or newer from
     the system packages (Alpine 3.22 or newer: `apk add nodejs npm`), or use the
     [Docker image](#docker). A Node.js 22.21 or newer on PATH is used on any libc.
   - Windows PowerShell 5.1 gets TLS 1.2 switched on for these downloads.
3. **cheap-eyes from npm:** that Node's npm installs `cheap-eyes@latest` into the
   install folder, without optional packages. `CHEAP_EYES_INSTALL_SPEC` names another
   version or a local `.tgz`.
4. **The server command:** `<node> <install folder>/node_modules/cheap-eyes/src/cli.js`,
   both paths absolute. Clients started from the Dock or the Start menu do not see the
   PATH of your shell.
5. **The clients:** each one only if it is on this computer. The installer touches only
   the `cheap-eyes` entry, and copies a file it changes to `<file>.cheap-eyes.bak`
   first:
   - **Claude Code**, when `claude` is on PATH:
     `claude mcp add --scope user cheap-eyes -- <command>`.
   - **Codex:** `codex mcp add cheap-eyes -- <command>` when `codex` is on PATH.
     Otherwise, when `~/.codex/config.toml` exists (or `$CODEX_HOME/config.toml`), it
     adds or replaces the `[mcp_servers.cheap-eyes]` table in that file, line by line,
     and leaves the rest of the file as it is. An entry written some other way (dotted
     keys, an inline table) is reported and not edited.
   - **Claude Desktop** is never registered: it runs cheap-eyes as the
     [extension](#claude-desktop), on its own Node.js, which does not take an entry that
     starts another Node.js with a script path. The summary says *skipped: install the
     cheap-eyes extension (.mcpb) instead - <the release's .mcpb URL> (…); Settings ->
     Desktop app -> Extensions: drag the .mcpb file into that window, or Advanced
     settings -> install from file*, and nothing is
     written to `claude_desktop_config.json`. An entry that an earlier installer put
     there (`cheap-eyes` or `cheap-eyes-local` whose first argument is in the install
     folder) is taken out on every install, update and uninstall, in each data folder
     Claude Desktop may use: `~/Library/Application Support/Claude` on macOS;
     `%LOCALAPPDATA%\Claude-Data\<app package>`, `%LOCALAPPDATA%\Claude-Data`,
     `%APPDATA%\Claude` and the copy inside the app package on Windows;
     `~/.config/Claude` on Linux. The file is copied to
     `claude_desktop_config.json.cheap-eyes.bak` first, and only those members of
     `mcpServers` are cut out: other servers and the app's own settings stay byte for
     byte. A file the earlier installer created and that holds nothing else is deleted.
     The summary names the file and the backup.
   - **Cursor**, when `~/.cursor` exists: `~/.cursor/mcp.json`.

   An earlier `cheap-eyes` entry (such as `npx -y cheap-eyes` from `init`) is replaced.
   Its environment (the key, a proxy) and the folders after the package name are
   carried over.

   **Next to a remote server.** When the client's `cheap-eyes` entry is a remote server
   (a `url`, `serverUrl`, or a `type` of `http`, `sse` or `streamable…`), that entry is
   left as it is and the local install is added as `cheap-eyes-local`: `claude mcp add
   --scope user cheap-eyes-local -- …`, `codex mcp add cheap-eyes-local -- …`, a
   `[mcp_servers.cheap-eyes-local]` table or a `"cheap-eyes-local"` key in the JSON
   files. The summary says *registered as cheap-eyes-local* with a line that the remote
   entry stays. A `cheap-eyes-local` entry that is not this install's (its first argument
   is not in the install folder) is kept too, and the client is skipped with the reason.
   When the remote `cheap-eyes` entry is gone, the next run registers as `cheap-eyes` and
   removes this install's `cheap-eyes-local`. If a client's config file cannot be read
   (Claude Code without `~/.claude.json`, say), the script only runs `mcp add`; it never
   removes an entry it cannot see.

   No key is asked or written: the first tool call [signs you in](#sign-in-from-the-chat).
6. **The proxy**, only with `-Proxy` / `--proxy`: the installed launcher runs
   `cheap-eyes set https_proxy <url>` (on Windows the launcher's own command, so `&` and
   `%` in the URL reach it intact), which writes the URL into the
   [settings file](configuration.md#the-settings-file). npm and nodejs.org are
   reached without it. The output never shows the URL's login.
   **The read roots**, only with `-ReadRoots` / `--read-roots`: the same way it runs
   `cheap-eyes set read_roots --add <dir>...`, with each folder made absolute against
   the folder the installer was started in. The folders join those already in the
   settings file; once the list exists, the project folder is no longer read by default.
7. **The summary:** it lists the Node.js used (path, version, downloaded or found), the
   install folder, the server command, and each client with registered, already
   registered, skipped (with the reason) or failed. The next step is to restart the
   client and ask it to use cheap-eyes; the first call shows a sign-in link.
   `<install folder>/cheap-eyes` (`cheap-eyes.cmd` on Windows) runs the other commands,
   such as `login`, `set` and `check-config`.

**Update:** run the installer again. It takes the newest cheap-eyes from npm and the
current Node.js LTS when it uses a downloaded Node. On Windows, a downloaded Node that a
running client still uses keeps its version: close the clients and run it again. A
second run with nothing new changes no file.

**Uninstall:**

| | |
|---|---|
| Windows | `install.cmd uninstall`, or `& ([scriptblock]::Create((irm https://raw.githubusercontent.com/st412m/cheap-eyes/main/install/install.ps1))) -Uninstall` |
| macOS, Linux | `curl -fsSL https://raw.githubusercontent.com/st412m/cheap-eyes/main/install/install.sh \| sh -s -- --uninstall` |

Uninstall removes only the client entries whose command points into the install
folder, under either name (`cheap-eyes` or `cheap-eyes-local`; in Claude Desktop the
ones an earlier installer added), then the install folder. The Claude Desktop extension
is not touched: remove it in Claude Desktop's extension settings.
A remote `cheap-eyes` entry is never touched; the summary lists it as kept. An entry
someone else made stays, and so do the
`.cheap-eyes.bak` copies. Without purge the state folder stays: results, the usage log,
the picked models and the stored key. `purge` (`-Purge`, `--purge`) deletes it as well.
A state folder of another name (`state_dir`) loses only the server's own files. The
home folder, a drive root or a folder that holds them is never deleted. The OpenRouter
key that the sign-in created is still valid in your OpenRouter account after a purge:
revoke it at [openrouter.ai/settings/keys](https://openrouter.ai/settings/keys) (label
`cheap-eyes`). The settings file is not touched, `https_proxy` included.

## Manual install without scripts

1. Install Node.js 22.21 or newer, the LTS from [nodejs.org](https://nodejs.org/).
2. Run `npm install --prefix <folder> cheap-eyes`, for example
   `~/.local/share/cheap-eyes`, or `%LOCALAPPDATA%\Programs\cheap-eyes` on Windows.
3. Note the two absolute paths: Node.js (`node -p process.execPath`) and
   `<folder>/node_modules/cheap-eyes/src/cli.js`.
4. Add the server to the client, with your paths in place of the examples.

Claude Code (user scope; `npx -y cheap-eyes` also works there when npx is on PATH):

```sh
claude mcp add --scope user cheap-eyes -- /usr/local/bin/node /home/me/.local/share/cheap-eyes/node_modules/cheap-eyes/src/cli.js
```

Codex, by command or in `~/.codex/config.toml`:

```sh
codex mcp add cheap-eyes -- /usr/local/bin/node /home/me/.local/share/cheap-eyes/node_modules/cheap-eyes/src/cli.js
```

```toml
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

Folders after `cli.js` become the read roots; without them the server reads its working
folder (see [default read root](configuration.md#default-read-root)). Claude Desktop
takes the [extension](#claude-desktop) instead.

Restart the client afterwards.

## Claude Code

```sh
npx -y cheap-eyes init
```

`init` checks that OpenRouter answers (and asks for a proxy when it does not), gets the
key (the existing `CHEAP_EYES_OPENROUTER_KEY`, a browser sign-in, or a pasted key),
picks the models, and offers to run `claude mcp add` for you. Then ask Claude Code:
*"Use eyes_run to list every TODO in the markdown files of this project, with the line
it's on."*

By hand, without `init`:

```sh
claude mcp add --scope user --env CHEAP_EYES_OPENROUTER_KEY=<OPENROUTER_KEY> --transport stdio cheap-eyes -- npx -y cheap-eyes
```

Without `--scope user`, Claude Code adds the server for the current folder only.
Claude Code keeps the key in its own settings file. The server reads the project folder
of each session (`CLAUDE_PROJECT_DIR`); it refuses the home folder and drive roots as a
default, so open Claude Code in a project folder, or name folders with
`cheap-eyes set read_roots <dir>...` (see [default read root](configuration.md#default-read-root)).

Without a key at all (`claude mcp add --scope user --transport stdio cheap-eyes -- npx -y
cheap-eyes`) the first call answers with a [sign-in link](#sign-in-from-the-chat).

A global install (`npm install -g cheap-eyes`) gives a stable `cheap-eyes` command and a
stable path for the [hook](hook.md) (`cheap-eyes hook install`).

## Sign-in from the chat

A local server (stdio: Claude Code, Codex, the Claude Desktop extension, other clients
that start `cheap-eyes` themselves) with no key does not refuse the first `eyes_run` or
`eyes_stats`. It first makes one unauthenticated request to OpenRouter (the public list
of Zero Data Retention endpoints, which `eyes_run` reads anyway), then starts the
OpenRouter sign-in (OAuth PKCE) with a listener on this
computer's loopback address (127.0.0.1 and ::1, a free port) and answers at once with a
short text for the assistant to show you:

```text
OpenRouter sign-in needed: no OpenRouter key on this computer yet. Show the user this link and the two sentences after it:
https://openrouter.ai/auth?callback_url=http%3A%2F%2Flocalhost%3A51234%2Fcallback&code_challenge=…&code_challenge_method=S256&key_label=cheap-eyes&state=…
Signing in there makes OpenRouter create a key labelled "cheap-eyes" for this computer, which cheap-eyes keeps in its state folder. After signing in, ask again (the link works for 10 more minutes).
```

Open the link in a browser on the same computer, sign in and approve. OpenRouter sends
the browser back to the listener, which accepts the one answer that matches, exchanges
the code for the key, stores it in `<state folder>/openrouter-key` (readable by your user
only: mode 0600, or on Windows an access list for your user and SYSTEM, see
[key storage](security.md#key-storage)) and closes. The browser page is sent only after that
exchange, and says how it went:

- *Signed in — key stored. You can close this tab and go back to the chat. Note: this key
  has no spending limit: set one at openrouter.ai -> Keys -> cheap-eyes (it is the real
  ceiling).*
- *Sign-in failed: <reason>; go back to the chat.* (`the terminal` for `cheap-eyes
  login`). The reason is OpenRouter's answer, such as `POST /auth/keys: HTTP 403 (Access
  denied by security policy.)` with what to do; never the code or the verifier.
- *cheap-eyes is still finishing the sign-in: check the chat.* when the exchange takes
  longer than 20 seconds.

Then ask again: the call runs with the new key, no restart needed. That answer starts with
*OpenRouter sign-in done: the key is stored in <file>.* and *Tell the user: this key has
no spending limit: set one at openrouter.ai -> Keys -> cheap-eyes (it is the real
ceiling).*, once. OpenRouter's sign-in (PKCE) cannot create a key with a limit: its
link takes no limit, and the key exchange takes only the code and the verifier. So set
the limit on openrouter.ai yourself; `eyes_stats` repeats the line while the key has
none, and `cheap-eyes login` prints it with a link to the key's page.

- A call while the sign-in waits gets the same link. After 10 minutes, or when you deny
  access, the listener closes and the next call gets a new link.
- When the last sign-in failed (the key exchange was refused, the network dropped), the
  next `eyes_run` or `eyes_stats` starts with one line, *The last OpenRouter sign-in did
  not finish: <reason>*, and then gives a new link. The line is shown once.
- When the request before the link gets HTTP 403 from OpenRouter (it refuses some
  regions), no link is given: the key exchange after the sign-in would be refused the
  same way. The answer says so and how to set a [proxy](#proxy) for this install:

  ```text
  OpenRouter sign-in needed: no OpenRouter key on this computer yet, but no sign-in link is given: OpenRouter refused this computer's request (GET /endpoints/zdr: HTTP 403 (Access denied by security policy.)), so it would refuse the key exchange after the sign-in too. OpenRouter refuses requests from this network (some regions are blocked). A proxy is needed: set a proxy for this install with `cheap-eyes set https_proxy http://host:port` (…), then restart the server (…)
  Tell the user this; once the proxy is set and the server restarted, ask again and the sign-in link comes.
  ```

  `cheap-eyes login` does the same check and stops with `cheap-eyes: no sign-in link: …`.
- When OpenRouter refuses the stored key (HTTP 401: revoked or deleted), `eyes_run` and
  `eyes_stats` say so and give a new link; a successful sign-in replaces the file.
- `CHEAP_EYES_OPENROUTER_KEY` (also the extension's key field) always wins over the
  stored key. `eyes_stats` (`key source:`) and `check-config` (`openrouter key:`) say
  which is in use, never the key.
- `cheap-eyes login` runs the same sign-in from a terminal: it prints the link, opens the
  browser and waits. `cheap-eyes login --no-browser` prints a link without the loopback
  answer instead: open it in any browser, on any machine, and paste the code the page
  shows (the paste mode of `init --no-browser`). `cheap-eyes logout` deletes the stored
  key; the key itself stays in your OpenRouter account until you revoke it there
  (`logout` prints the link to its page).
- The browser must run on the computer of the server: the answer comes back to
  `localhost`. On a machine you reach over SSH, run `cheap-eyes login --no-browser`
  there, or set `CHEAP_EYES_OPENROUTER_KEY`.
- An HTTP server (`serve --http`, the Docker image, the Home Assistant app) never starts
  a sign-in: it uses the key of whoever runs it, and without one it answers as before.

## Claude Desktop

Claude Desktop runs cheap-eyes as an extension (`.mcpb`), on the Node.js built into
Claude Desktop. The install scripts do not set it up, and a block in
`claude_desktop_config.json` is not the way either: that Node.js does not run an entry
that starts another Node.js with a script path, and an entry named `cheap-eyes` would
collide with the extension's name.

1. Download `cheap-eyes-<version>.mcpb` from the
   [latest release](https://github.com/st412m/cheap-eyes/releases/latest).
2. In Claude Desktop open **Settings → Desktop app → Extensions** and drag the `.mcpb`
   file into the window, or open **Advanced settings** there and install it from the
   file. Double-clicking the file works only where `.mcpb` files are associated with
   Claude Desktop.
3. Fill in the settings it shows and save.

If that settings dialog was closed with **Cancel**, the extension is installed but stays
disabled until **Folders to read** is set. Open **Settings → Desktop app → Extensions**,
click cheap-eyes, then **Configure**; add a folder, save, and switch the extension on.
The same place changes the settings later and removes the extension.

The extension's settings ask for:

- **OpenRouter key** (optional: leave it empty to [sign in from the chat](#sign-in-from-the-chat));
- **Folders to read** (required: at least one folder, or the form cannot be saved;
  Claude Desktop has no project folder);
- **Proxy**: leave it empty for a direct connection; fill it only where OpenRouter
  refuses your network (`http://host:port`, with the login in it when the proxy needs
  one);
- **Daily budget (USD)**, default 1;
- **Price cap: input / output (USD per 1M tokens)**, both or neither: passed as
  `CHEAP_EYES_MAX_PRICE_IN` / `CHEAP_EYES_MAX_PRICE_OUT`, the same as
  `max_price_usd_per_mtok` (see [without a price cap](configuration.md#without-a-price-cap)).
  One filled without the other is a settings error that every tool call reports.

The models are picked on the first job. `eyes_stats` shows the Node version and the
proxy state the extension runs with.

## Home Assistant app

Home Assistant renamed *add-ons* to *apps* in 2026.2; on older versions the same menus
say *Add-ons* and *Add-on Store*.

1. Add this repository in the app store: menu ⋮ → **Repositories** →
   `https://github.com/st412m/cheap-eyes`.
2. Install **cheap-eyes**. Supervisor builds the image on your machine from the pinned
   `cheap-eyes` release on npm.
3. Set `openrouter_key` and start the app. It generates the HTTP token, writes it into
   the `http_token` option and prints the connector path once in the log.
4. Copy the connector path from the log, or the token from the Configuration tab, into
   your client.

Options, the connector URL and what a leaked token gives are in
[the app documentation](../ha-addon/cheap_eyes/DOCS.md).

## Docker

The image `ghcr.io/st412m/cheap-eyes` (linux/amd64 and linux/arm64) serves the HTTP
mode on port 3400. Settings are environment variables; the folders to read are mounted
under `/input`; the state, the picked models and the token live in the volume `/data`.

```sh
docker run -d --name cheap-eyes -p 127.0.0.1:3400:3400 \
  -e CHEAP_EYES_OPENROUTER_KEY=<OPENROUTER_KEY> \
  -v cheap-eyes-data:/data \
  -v /home/me/notes:/input/notes:ro \
  ghcr.io/st412m/cheap-eyes:0.4.1
docker logs cheap-eyes
```

The log shows the connector path once, when the token is generated;
`docker exec cheap-eyes cheap-eyes token` shows it again. `compose.example.yaml` is the
same setup for Compose: copy it to `compose.yaml`, put the key into `.env` next to it,
then `docker compose up -d`.

Paths in jobs are paths inside the container (`/input/notes/…`, not the host path).
The repository's `Dockerfile` builds the same image yourself, from npm or from an
`npm pack` tarball (`--build-arg CHEAP_EYES_TARBALL=<file>`).

## Other MCP clients

Any client that starts a stdio server takes this block (Node.js must be installed;
`npx -y cheap-eyes init --client other` prints it with your key, without the folder):

```json
{
  "mcpServers": {
    "cheap-eyes": {
      "command": "npx",
      "args": ["-y", "cheap-eyes", "/home/me/notes"],
      "env": { "CHEAP_EYES_OPENROUTER_KEY": "<OPENROUTER_KEY>" }
    }
  }
}
```

The folders after `cheap-eyes` are the read roots. Without them the server reads its
working directory, unless that is the home folder or a root (see
[default read root](configuration.md#default-read-root)). A client that only speaks
HTTP connects to the [HTTP mode](#http-mode).

## claude.ai

claude.ai reaches only servers on the internet, so it needs the HTTP mode (`cheap-eyes
serve --http`, the Docker image or the Home Assistant app) behind **your own reverse
proxy that terminates TLS**; cheap-eyes does not provide one. Add
`https://<host>/private_<token>/mcp` in **claude.ai → Settings → Connectors → Add custom
connector**. The token works as a password; see [security](security.md#http-mode).

## HTTP mode

```sh
cheap-eyes serve --http [--port 3400] [--host 127.0.0.1] [--token-file FILE]
```

Streamable HTTP, a fresh stateless MCP server per request. The token comes from
`--token-file`, the env var `CHEAP_EYES_HTTP_TOKEN`, or `<state dir>/token`; when there
is none, the server generates one (32 random bytes as 64 hex characters), saves it there
and prints, once, the file, the connector path and the Bearer header line.
`cheap-eyes token` prints the two lines again; `cheap-eyes token --new` replaces the
saved token (a running server keeps the old one until it is restarted, and every client
must be updated). Two ways in:

- `https://<host>/private_<token>/mcp`: the secret path. Works as a **claude.ai custom
  connector**.
- `https://<host>/mcp` with an `Authorization` header carrying the bearer token.

The default bind is `127.0.0.1`. For clients on other machines, bind another `--host`
and put a TLS reverse proxy in front. `serve --http` has no default read root: give
`read_roots` through `CHEAP_EYES_READ_ROOTS` or `cheap-eyes set read_roots`. How the
token, wrong paths and the bind address are handled is in
[security](security.md#http-mode).

Claude Code against an HTTP instance:

```sh
claude mcp add --scope user --transport http cheap-eyes https://<host>/private_<token>/mcp
```

Without `--scope user`, Claude Code adds the server for the current folder only.

## Proxy

There is no proxy by default anywhere. If OpenRouter refuses your network (see
[troubleshooting](troubleshooting.md#openrouter-answers-403-access-denied-by-security-policy)),
the calls to OpenRouter need a proxy:

- **A local install** (the install scripts, a manual install, `npx`): the `https_proxy`
  setting, `cheap-eyes set https_proxy http://host:port` (`http://<USER>:<PASS>@host:port`
  when the proxy needs a login; `set https_proxy ""` removes it), or the installer's
  `-Proxy <url>` / `--proxy <url>`, which runs that command. Then restart the client.
  The stdio server, `login`, `init`, `check-config`, `models` and `bench` all use it
  (see below how it is switched on).
- **`cheap-eyes init`** asks for one when OpenRouter answers 403, and puts it into the
  client command it runs or prints; a proxy from the `https_proxy` setting is used and
  not copied into the client entry.
- **Claude Desktop extension:** the **Proxy** field of its settings.
- **Home Assistant app:** the `https_proxy` option.
- **Anywhere else** (Docker, `serve --http`, or a client entry of your own): set both
  variables (Node ≥ 22.21 or 24):

```sh
HTTPS_PROXY=http://proxy.example.com:3128
NODE_USE_ENV_PROXY=1
```

Without `NODE_USE_ENV_PROXY=1` Node ignores `HTTPS_PROXY`.

Which proxy wins, first to last: `CHEAP_EYES_HTTPS_PROXY` in the environment, then
`HTTPS_PROXY` (when Node uses it, that is with `NODE_USE_ENV_PROXY=1`), then the
`https_proxy` setting. `cheap-eyes set https_proxy` warns when an environment variable
would take precedence over the value it writes.

The extension passes its proxy in `CHEAP_EYES_HTTPS_PROXY`, because Node refuses to start
when `HTTPS_PROXY` holds an unfilled placeholder. A stdio server that finds a URL there,
or in the `https_proxy` setting, switches the proxy on in its own process with
`http.setGlobalProxyFromEnv` (Node 24.14 or newer, 25.4 or newer); on an older Node from
22.21 on it starts itself again with `HTTPS_PROXY` and `NODE_USE_ENV_PROXY=1` and relays
the client through that copy. When that copy cannot start, the server stays up in the
setup state and every tool call says why. The terminal commands switch it the same way.

The same proxy is used for `https://` URLs in `eyes_run.files`; `http://` URLs use
`HTTP_PROXY` and go direct when only `HTTPS_PROXY` is set. Fetching URLs through a
proxy needs Node ≥ 22.21 (≥ 24.5 on 24); see [URL fetch](security.md#url-fetch).

`check-config`, the start line and `eyes_stats` print the proxy state (`direct`, or
`HTTPS_PROXY set` with where it came from and how it was switched on) and the proxy with
its login masked: `HTTPS_PROXY set (from https_proxy in <settings file>, switched on in
this process): http://***:***@proxy.example.com:3128`. The login never appears in
output; the settings file keeps it in plain text.
