# Security

What the model can reach, what leaves your machine and where it goes, which files and
URLs the server may read and write, how secrets are masked, how HTTP mode is guarded,
and what a leaked token gives. Read this before pointing `read_roots` at sensitive folders or
exposing the server beyond your own machine.

## The model has no tools

The model has **no tools at all**: it cannot open files, browse or call anything. It
sees only the masked, numbered lines the server chose to send, so a prompt injection
hidden in a log line has nothing to reach for, and every claim it makes can be traced
to a line the server knows it sent. Everything the model returns is framed as
untrusted output (`--- untrusted model output ---` … `--- end ---`).

## Where data goes

- The server talks to `openrouter.ai` for `eyes_run` calls and the model and key
  lists. The only other requests are the `http(s)` URLs named in `eyes_run.files`,
  fetched by the server itself (see [URL fetch](#url-fetch)); `url_input: false` turns
  them off. Nothing else leaves the machine.
- Every request requires Zero Data Retention endpoints — providers that don't store
  your prompts (`provider: {zdr: true, data_collection: "deny"}`) — and switches
  OpenRouter's prompt compression off. A model id without a ZDR endpoint is refused,
  never silently replaced. OpenRouter only, ZDR endpoints only.
- Your OpenRouter account's own guardrails and privacy settings apply on top; see
  [account availability](models.md#account-availability).
- The API key comes from the env var `CHEAP_EYES_OPENROUTER_KEY`, else from the key
  stored by a sign-in (see [key storage](#key-storage)). It is never logged, echoed or
  put in error messages, results or the sign-in text. `cheap-eyes set` refuses it, and
  `cheap-eyes init` hands it only to the client (`claude mcp add`, or the JSON block it
  prints).
- A proxy URL may carry a login: the start line, `check-config`, `eyes_stats`,
  `cheap-eyes set` and the install scripts show the proxy with the login masked
  (`http://***:***@host:port`), never the login. The `https_proxy` setting keeps the URL
  in plain text in the settings file.

## Read roots and paths

- Without `read_roots` from any source, a stdio server reads the project folder
  (`CLAUDE_PROJECT_DIR`, else its working directory), resolved with `realpath`. It is
  refused as a default when it is the home folder, a folder that contains the home
  folder, or a filesystem or drive root; then no file is read until a folder is named
  (URLs still work). `serve --http` has no default. See
  [default read root](configuration.md#default-read-root).
- `files` takes absolute paths or globs that start inside a `read_roots` entry;
  relative paths are refused.
- Each file is resolved with `realpath` and must still lie inside a read root, compared
  by path segments, case-insensitive on Windows, UNC paths (`\\host\share\…`)
  included.
- Any `..` segment is refused.
- Binaries, unsupported formats (see [formats](formats.md#refused-formats)) and files
  over the size limits are refused, never truncated. Every refusal names the path.
- Every format but plain text is extracted in a worker thread with a timeout and a
  heap cap, so a hostile file cannot hang or exhaust the server. ZIP containers are
  read with limits on entries and unpacked size, and XML without DTD processing (no
  entity expansion).
- Globs honour the nearest `.gitignore`.
- A line range `#L100-L400` works on a single file only.

### Deny list

Deny-listed names are refused: the built-in list `.env*`, `*.key`, `*.pem`, `id_*`,
`secrets.yaml`, `*.db`, `.git/**`, `node_modules/**`, plus your own `deny_globs`
(added to the built-in list, never replacing it).

## URL fetch

A URL in `files` is fetched by the server; the agent never sees the raw page.

- **Scheme and port:** `http` and `https` only, ports 80 and 443 only; URLs with a
  user name or password are refused. No cookies, no `Authorization`.
- **Address guard:** before every request and every redirect (at most 5), IP literals
  and every address the host name resolves to are checked against a `net.BlockList`:
  loopback, `0.0.0.0/8`, RFC 1918, CGNAT `100.64.0.0/10`, link-local
  `169.254.0.0/16` (cloud metadata `169.254.169.254` included) and `fe80::/10`, ULA
  `fc00::/7`, multicast, reserved `240.0.0.0/4`, `::` and `::1`, IPv4-mapped IPv6 of
  all of those, the whole IPv4-compatible `::/96`, and the IPv4 address inside NAT64
  (`64:ff9b::/96`, `64:ff9b:1::/48`) and 6to4 (`2002::/16`) addresses. One blocked
  address refuses the URL; the message names the host, not the addresses.
- **Pinned connection:** without a proxy the connection uses only the addresses that
  passed the check (the server's own `lookup`), so a DNS answer that changes between
  the check and the connection (DNS rebinding) cannot reach a private address. The
  `Host` header and the TLS name check stay on the host name.
- **Behind a proxy** (`HTTPS_PROXY` for `https://`, `HTTP_PROXY` for `http://`, with
  `NODE_USE_ENV_PROXY=1`; Node ≥ 22.21 or ≥ 24.5), the proxy resolves the name itself.
  The local check still runs and refuses a name that resolves to a blocked address
  here, but it is best effort: the proxy may resolve differently. A name that does not
  resolve locally is left to the proxy. With a proxy set and an older Node, URL fetches
  are refused rather than sent around the proxy.
- **Limits:** Pages and documents read whole use `url_timeout_s` for the whole
  fetch and `max_url_bytes` after decompression. For streamed plain text, the
  timeout applies to response headers and each gap between chunks, and
  `max_scan_bytes` caps the body. An allowlist limits content types.
  [URL input](tools.md#url-input)
- **What is kept:** the fetched text is masked like a file. The full URL (every query
  value masked) and the final URL after redirects go to the sources index of the
  result; the usage log holds the host and the size only.

## Secret masking

Masking is always on and cannot be switched off per call. It runs on the file lines
and on the task before anything leaves the machine, and each header counts the hits
per pattern. Grep runs on the masked text, so a pattern cannot be used to probe a
secret. Existing masks such as `[token]` or `<SECRET>` stay as they are.

- **Token shapes:** UUIDs → `[uuid]`; 43-character base64/base64url keys (WireGuard,
  Reality) → `[key]`; exactly 32 hex characters → `[id]` (40-character commit SHAs and
  short hashes survive); mixed-case alphanumerics 28–40 long with a digit →
  `[token]`; `sk-…` keys → `[key]`; GitHub tokens (`ghp_…`, `github_pat_…`), JWTs and
  Telegram bot tokens → `[token]`. AWS access key ids starting with `AKIA` or `ASIA`,
  and Slack `xox…` and `xapp-` tokens → `[token]`. The same applies to recognized
  tokens from GitLab, PyPI, npm, Hugging Face, Docker, DigitalOcean, Stripe, Google,
  SendGrid, Yandex Cloud, Sentry, HashiCorp Vault, Grafana, Tailscale, Atlassian,
  Notion, Figma, Postman, Shopify, Databricks, Pulumi, Terraform Cloud, 1Password,
  Groq and xAI. age secret keys and formatted bcrypt, Unix crypt, Apache apr1 and
  Argon2 password hashes also become `[token]`. The npm, Hugging Face, Google,
  SendGrid, Notion, Groq and xAI shapes accept longer tails of the same form.
- **Headers** → `[token]` for authorization values, bearer tokens and the full
  value of a `Cookie` or `Set-Cookie` header containing a cookie pair. Quoted object
  keys and each matching item in a header array are also recognized, including
  in escaped JSON.
- **Key–value secrets** in JSON, YAML, env and INI form include keys with segments
  ending in `password` or `passwd`, and segments such as `pwd`, `secret`, `token`,
  `passphrase`, `psk` or `presharedkey`. A `key` segment alongside `api`, `access`,
  `private`, `secret`, `client` or `auth` also qualifies. Examples include
  `PGPASSWORD`, `bot_token` and `apiKey`. `PWD`, `OLDPWD` and `cache_key` stay
  readable. Russian labels such as `пароль от базы` work before a separator. A
  YAML block value (`|`, `>`) under a secret key is masked line by line. Compound
  keys ending in the segment `pass`, such as `MQTT_PASS` and `smtpPass`, are also
  masked in assignments and YAML blocks. In assignments, ordinary status words,
  numbers, percentages and durations under these keys stay readable. JSON keys and
  values escaped once or twice in logs are also recognized.
- **Markdown** supports emphasized keys and inline-code keys with a separator.
  In a table, a plain or emphasized secret key masks the next cell, including
  any escaped pipes inside that cell.
- **Placeholders** such as `${NAME}`, `{{ value }}` and `***` stay readable as
  complete values. An expansion with a default or a template with a quoted
  literal is masked.
- **Several pairs on one line:** a secret after a non-secret pair is masked too,
  including inside a quoted log message. Quotes around surrounding fields stay in
  place.
- **Token counters:** numeric values under counter keys such as `token_count` and
  `prompt_token_budget` stay readable when the rest of the key name does not mark a
  secret. Values under `password`, `token`, `otp_token` and `secret_token_count` are
  still masked even when they are numbers.
- **URLs** keep the scheme and host when credentials before `@` are masked.
  Slack and Discord webhook URLs keep the host and fixed path. VLESS/Reality
  query values `pbk` and `sid` and signed URL query values `X-Amz-Signature`,
  `X-Goog-Signature`, `sig` and `signature` are masked.
- **Command lines** mask values after secret flags, curl user credentials in
  spaced, attached and clustered forms, MySQL-family and sshpass passwords,
  Docker and Podman login passwords, and Redis CLI authentication values.
  File options such as `--token-file PATH` stay readable.
- **Markup and connection strings** mask text in XML elements with a secret tag
  name. A secret `name` or `key` attribute marks the element text and its `value`
  attribute for masking. Escaped XML tags and Azure Storage account keys are
  also recognized.
- **PEM blocks** → `[key]`.
- **Your own patterns** from `mask.extra_patterns` → `[token]`.

Masking is pattern-based. A bare `pass: value`, a Redis configuration line such as
`requirepass value` or a backticked key in a Markdown table can leave the value
readable. Shell defaults in free text and passwords in prose can pass too,
including when the separator is written as `%3D` or `\u003d`. The same applies to
credentials in `.netrc` and values passed to a function in a script. Email addresses
and phone numbers are outside masking.
Add custom rules with `mask.extra_patterns` and audit with `dry_run`.

## Key storage

Only a finished OpenRouter sign-in writes the key: from the chat on a local (stdio)
server, or `cheap-eyes login`. It goes to `<state_dir>/openrouter-key`, one line, through
a temporary file and a rename. The HTTP token file (`<state_dir>/token`) is written the
same way. Who can open the two files:

- **macOS and Linux:** the file is created with mode 0600: read and write for your user
  only.
- **Windows:** the mode has no effect, and a new file inherits the access list of its
  folder. `%LOCALAPPDATA%` can be open to other accounts (Codex adds
  `CodexSandboxUsers` with read access there, so its sandboxed commands could read the
  key). So cheap-eyes runs this on the still-empty temporary file, before it writes the
  secret into it:

  ```text
  icacls <file> /inheritance:r /grant:r *<your SID>:F *S-1-5-18:F
  ```

  Inheritance is off, and only your user and SYSTEM get full control. Both are named by
  SID, because account names are localized (SYSTEM is `NT AUTHORITY\СИСТЕМА` on a
  Russian Windows). Your SID comes from `whoami /user`, and `S-1-5-18` is SYSTEM on
  every Windows. That command keeps the entries a file was created with: a process with
  an elevated administrator's token, in a folder that passes nothing down, creates files
  with entries of their own for Administrators and SYSTEM. So cheap-eyes then reads the
  list back (`icacls <file> /save`) and removes every other account with `/remove:g`.
  The Administrators group gets no entry; an administrator can still take ownership of
  the file. The rename keeps this access list.
- **When that fails** (icacls or whoami missing or refusing, a file system without access
  lists), the file is still written. The server or command logs the failure to stderr,
  and `check-config` shows `key file: NOT protected: …` (or `token file:`) with the
  command that fixes it (with `/remove:g "*<account>"` for each other account the file
  names itself). A file written before cheap-eyes did this keeps its old access
  list until it is written again (`cheap-eyes login`, `cheap-eyes token --new`) or fixed
  with that command.
- `check-config` reads the real state every time: `key file: this user and SYSTEM only
  (inheritance off)` on Windows, `this user only (mode 600)` elsewhere.

Only these two files are restricted this way. The rest of the state folder (results,
source copies, quote excerpts, the usage log) keeps the access list of its folder.
Plain-text `extract` jobs save only the masked lines the job kept within 20 source
lines of each checked quote, with the original line numbers and fold ranges.
`eyes_result around` reads these excerpts locally, or uses existing masked copies
for documents and URLs. The excerpts follow the result's retention and size limits.

Anyone who can read
the key file can spend on the key up to its OpenRouter limit. A key made by the sign-in
has no limit (OpenRouter's sign-in cannot set one): set one at openrouter.ai → Keys.

- The sign-in is OAuth PKCE (S256) with a random `state`. The listener binds the
  loopback addresses only (127.0.0.1 and ::1) on a free port, accepts the one callback
  whose `state` matches, exchanges the single-use code at OpenRouter, and closes; it
  gives up after 10 minutes. The text the assistant shows holds the link only.
- An HTTP server never starts a sign-in: its key is the operator's.
- `CHEAP_EYES_OPENROUTER_KEY` wins over the stored key.
- `cheap-eyes logout` deletes the file. The key itself stays valid in the OpenRouter
  account until it is revoked there; `logout` prints the link to its page (the link
  carries the key's SHA-256, not the key).

## Writes

With `write_roots` empty (the default) the server writes nowhere outside its
`state_dir`. Export into your folders is opt-in and guarded: see
[export](results.md#export). The server never applies the edits it proposes.

## HTTP mode

- A token of at least 32 characters is required. It comes from `--token-file`, env
  `CHEAP_EYES_HTTP_TOKEN` or `<state_dir>/token`; with none of them the server
  generates one (32 random bytes as 64 hex characters) and saves it there, readable by
  your user only (see [key storage](#key-storage) for each system). It is
  never read from the settings file or the command line. It may contain only
  `A-Z a-z 0-9 . _ ~ -`, since it is also a URL path segment. It is compared in
  constant time.
- A wrong path gets a bare 404 without `WWW-Authenticate`. `/.well-known/oauth-*` is
  404 too, so claude.ai sees an authless server and never starts an OAuth flow.
- A wrong bearer token gets 401.
- The token is printed once when it is generated and by `cheap-eyes token`; never in
  request logs, errors or results. The request path is never logged.
- Request limits. The body of a request that passed the token check (and, on a
  loopback bind, the `Host`/`Origin` checks) is read by the server, at most 1 MiB, and
  parsed before MCP sees it; the body of a refused request (404, 401, 403) is never
  read. So a client sending a large body without the token may see the connection
  closed instead of the 404 or 401, and one whose large body is refused by the
  `Host`/`Origin` check may see it closed instead of the 403. A larger body gets 413
  with `Connection: close`: the server reads and discards up to 4 MiB more for at most
  5 seconds, so the client receives the 413 instead of a connection reset, then closes
  the connection. A `Content-Length` over 5 MiB is refused at once, without reading. A
  body that is not valid JSON gets 400 with a JSON-RPC parse error.
- Every answer with status 400 or above except 404 is logged as one line: HTTP method,
  status, short reason, the JSON-RPC method and the `MCP-Protocol-Version` header when
  known. Never the token, the path or the body. A 404 (wrong path, `/.well-known/*`) is
  not logged: a public server gets scanner traffic. See
  [troubleshooting](troubleshooting.md#http-error-lines-in-the-log).
- Tool arguments with more than 2000 array elements and object members in total are
  refused before validation (over stdio too).
- On the default loopback bind the server also checks the `Host` and `Origin`
  headers; with any other `--host` the token is the only guard, so put a TLS reverse
  proxy in front for remote clients.

## If the token leaks

Whoever has it can, until you change it:

- run `eyes_run` over everything under `read_roots` and read the masked results;
- read the results already stored in the results store;
- write result files into `export_dir`, if set;
- make the server fetch public web pages (not private addresses) and read the masked
  text, unless `url_input` is `false`;
- spend money up to `daily_budget_usd` per day and the key's own limit.

Change the token (`cheap-eyes token --new`, or a new value where you set it) and
restart the server; consider rotating the OpenRouter key.

If the export folder is shared with other tools, the server writes there with its own
rules only: whatever conventions other tools keep in that folder (for example a notes
vault) do not apply. Keep it a scratch folder.
