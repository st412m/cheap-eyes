# Privacy Policy

Last updated: 2026-12-23

cheap-eyes has no telemetry, no analytics and no account of its own, and it sends
nothing to its authors. It connects to two kinds of places only: OpenRouter
(`openrouter.ai`), under your own OpenRouter key, and the web pages you name in a job.
Everything else it keeps stays on the computer that runs it.

## What it sends to OpenRouter

What OpenRouter does with what it receives is governed by
[OpenRouter's privacy policy](https://openrouter.ai/privacy) and its terms.

The model calls go to `https://openrouter.ai/api/v1/chat/completions`, with your key in
the `Authorization` header. cheap-eyes calls no other host for them and follows no
redirect. A call is made by `eyes_run` in the modes `extract`, `draft`, `edits` and
`schema`, by the short test jobs of the model pick (a built-in text, not yours), and by
`cheap-eyes bench` over the documents of the suite you run. Each call carries:

- **a fixed system prompt**: the rules for the model and the answer format of the mode;
- **your input**: the lines of your files or pages that are left after the filters
  (`grep`, `time`, line range), numbered, each file under its name (its path below the
  read root, or `host/path` for a page), **after masking**;
- **the task** you gave, after masking;
- the model id, sampling settings from your settings (only the ones listed in
  [configuration](docs/configuration.md)) and the output limit.

**Masking** runs before anything leaves the machine, on the file text and on the task:
API keys, tokens, passwords under secret-looking keys, `Authorization` headers, URL
credentials, PEM blocks and your own `mask.extra_patterns` are replaced with
placeholders such as `[token]`. It is pattern-based: a secret in an unusual shape can
pass. `dry_run` shows the exact request bodies without sending them. The full list is in
[security](docs/security.md).

**Zero Data Retention.** Every model request carries
`"provider": { "zdr": true, "data_collection": "deny" }`, which asks OpenRouter to route
it only to endpoints with zero data retention and to no provider that may collect data.
Before a call cheap-eyes also checks that the model has an endpoint in OpenRouter's public
list of zero-data-retention endpoints and refuses the model otherwise. With a price cap
the request also carries `max_price`. OpenRouter's context-compression plugin is switched
off in every request.

**Other OpenRouter calls** carry none of your content: the public list of
zero-data-retention endpoints and the public model list (without your key; the endpoint
list is also read before a sign-in link is shown, to check that OpenRouter answers this
network), the list of models your key may use, and your key's limit and usage (with your
key).

`grep` mode and `dry_run` send nothing to a model (`dry_run` reads the public endpoint
list only). What OpenRouter and the model provider do with a request is governed by
their own terms ([OpenRouter's privacy policy](https://openrouter.ai/privacy)).

When you set a proxy (`HTTPS_PROXY` with `NODE_USE_ENV_PROXY=1`, the `https_proxy`
setting of a local install, or the proxy setting of the Claude Desktop extension or the
Home Assistant app), these connections go through it. The `https_proxy` setting is
written by `cheap-eyes set https_proxy <url>` or by the install scripts' `-Proxy` /
`--proxy`, into the settings file in plain text: a login in the proxy URL is readable by
whoever can read that file. cheap-eyes shows a proxy only with its login masked
(`http://***:***@host:port`).

## Web pages you name

An `http(s)` URL in `eyes_run.files` is fetched by the server itself with a plain `GET`:
User-Agent `cheap-eyes/<version>` with the project link, or with `url_contact` when you
set one; no cookies and no credentials (a URL with a login in it is refused). Private,
local and metadata addresses are refused. The page text then goes through the same
masking and to OpenRouter as above. `url_input: false` switches URL input off.

## Signing in with OpenRouter

There are three ways to get a key without copying it by hand: a local (stdio) server
that has no key answers the first `eyes_run` or `eyes_stats` with a sign-in link for
your assistant to show you; `cheap-eyes login` prints the same link in a terminal; and
`cheap-eyes init` opens it in your browser. The link goes to
`https://openrouter.ai/auth` with a one-time PKCE challenge and the key label
`cheap-eyes`; OpenRouter sends the browser back to a listener on this computer's
loopback address only (127.0.0.1 and ::1), which accepts the one answer that matches and
then closes (after 10 minutes at the latest for the link from the chat and `login`, 5
for `init`); the code is exchanged for the key at OpenRouter, and only then does the
browser's page say whether the key was stored or why not. With `--no-browser` (`init`
or `login`) no listener is started: you paste the code the page shows instead. A server
in HTTP mode never starts a sign-in. When a sign-in from the chat does not finish, the
server keeps the reason in memory (never the code or the verifier) and says it once, at
the next `eyes_run` or `eyes_stats`.

**Where the key is kept.** The sign-in from the chat and `cheap-eyes login` store the
key in the state folder, in the file `openrouter-key`
(`%LOCALAPPDATA%\cheap-eyes\openrouter-key` or
`~/.local/state/cheap-eyes/openrouter-key`), readable by your user only:

- on macOS and Linux the file has mode 0600;
- on Windows, where the mode does nothing, cheap-eyes turns off the access list the file
  would inherit from its folder and gives full control to your user and SYSTEM only
  (`icacls <file> /inheritance:r /grant:r *<your SID>:F *S-1-5-18:F`, before the key is
  written into it), and removes any other account the file names itself. Without that, other accounts that may read `%LOCALAPPDATA%` could read
  the key, such as the `CodexSandboxUsers` group Codex adds there.

If that fails, the file is still written, and `cheap-eyes check-config` says
`key file: NOT protected` with the command that fixes it. Details:
[key storage](docs/security.md#key-storage). `cheap-eyes logout`
deletes the file; deleting it by hand works too. The key itself stays valid in your
OpenRouter account until you revoke it there (`logout` prints the link to its page).

`init` stores no key: it hands it to `claude mcp add` (Claude Code keeps it in its own
settings file, `~/.claude.json`) or prints the client configuration with the key for
you to paste. `cheap-eyes set` refuses to put a key into the settings file. The server
uses the environment variable `CHEAP_EYES_OPENROUTER_KEY` when it is set, otherwise the
stored key; the Claude Desktop extension keeps a key typed into its settings as a
sensitive field. The key is never logged or shown in a tool answer.

## What it keeps on your computer

In the state folder (`%LOCALAPPDATA%\cheap-eyes` or `~/.local/state/cheap-eyes`;
`state_dir` or `CHEAP_EYES_STATE_DIR` move it):

- **Results:** `results/<id>.md` (the checked answer) and `results/<id>.check.json` (the
  header, the paths or URLs of the files, sizes and line counts, the filters including
  the `grep` pattern, the check report). For `dry_run` the `.md` holds the exact request
  bodies, masked input and task included.
- **Source copies:** `results/<id>.sources/` keeps the masked text as it was numbered for
  the model, with the path or URL and a SHA-256 of the original: always for documents and
  pages, and for plain text files in `schema` mode. For plain-text `extract` jobs
  the folder can also hold masked excerpts for `eyes_result` with `around`. These
  contain only lines the job kept within 20 source lines of a checked quote,
  with their original line numbers and fold ranges. Viewing them reads the saved
  result without reopening the original file.
- **Retention:** results, source copies and quote excerpts are deleted after
  `results_retention_days` (default 14), and the oldest go first while the store is over
  `results_max_mb` (default 500). This runs when the server starts and every hour while
  it runs; a running job is never touched.
- **Usage log:** `usage.jsonl`, one line per job: time, mode, alias, models, file names
  and sizes (a page by its host only), tokens, cost and status. New jobs also record
  summed calls, tokens and charges by model and provider, with estimates marked.
  The log contains no task, file content or answer. It is not pruned; the daily
  budget is counted from it.
- **Picked models:** `models.json` (the ids, the price cap, the test results) and
  `probe/` with the built-in test text.
- **Exports:** only when you set `write_roots` and then `export_dir` or a job's
  `export_to`: copies of results inside `write_roots`, listed in `exports.jsonl`.
  `export_retention_days` (default 0 = never) lets the server delete its own unmodified
  exports.
- **The HTTP token** of `cheap-eyes serve --http`, in the file `token`, readable by your
  user only the same way as the key (mode 0600; on Windows the access list described
  [above](#signing-in-with-openrouter)).
- **The OpenRouter key** from the sign-in, in the file `openrouter-key` (see
  [above](#signing-in-with-openrouter)); only when you signed in from the chat or with
  `cheap-eyes login`.

Only these two files get their own access list. The other files of the state folder keep
the access list of the folder they are in.

The settings file is written only by you, `cheap-eyes set`, `cheap-eyes init` (the
read folders) and the install scripts (`https_proxy`, when you pass a proxy); it never
holds the key, but it holds a proxy URL with its login when you put one there. `cheap-eyes hook install` writes one entry into
Claude Code's `settings.json`. Logs go to the standard error stream only, never to a
file of their own.

## HTTP mode

With `cheap-eyes serve --http` (also the Docker image and the Home Assistant app) the
files are read on the machine that runs the server, and the model calls go out under the
key of whoever runs it. Every request needs the token. The server logs one line for each
error answer other than 404; the token, the request path and the request body are never
logged.

## What your AI client receives

Results, quotes, file names, paths and every other tool answer go to the MCP client you
connected cheap-eyes to, such as Claude Code or Claude Desktop. What that client does
with them is governed by its own privacy policy.

## Contact

Questions about this policy: [GitHub issues](https://github.com/st412m/cheap-eyes/issues).
