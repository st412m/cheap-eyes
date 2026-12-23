# Changelog

## 0.5.0 — 2026-12-23

### Fixed

- **Secrets in more everyday formats are now masked.** All earlier versions
  could send these secrets to the model with some or all of the value still
  readable: prefixed and compound keys, shell defaults under secret keys,
  Russian labels and YAML blocks under the newly recognized keys, passwords
  in curl, MySQL-family commands, sshpass, Docker and Podman login, Redis CLI
  and spaced secret flags, cookies, secret XML elements and HTML or XML value
  attributes, Markdown tables and emphasized keys, escaped JSON, additional
  service tokens, webhook URLs, signed URL signatures, Azure Storage account
  keys and password hashes. If you sent a file with a secret in one of these
  forms through an earlier version, rotate it. Bare `pass: value`,
  `requirepass value`, backticked table labels, secrets in prose and other
  forms can still pass through. See the list of tokens and limits in
  [Secret masking](https://github.com/st412m/cheap-eyes/blob/main/docs/security.md#secret-masking).
- **Interrupted model responses are handled even after the response starts.**
  Timeouts move on to an eligible fallback if available, dropped connections
  are retried, and the estimated prompt cost counts toward the daily budget.
- **Spending by model no longer double-counts jobs.** Old jobs without a
  breakdown keep their total once.
- **FB2 books with a DOCTYPE are read as books.** The document reader skips the
  declaration and also receives a security update.

### Changed

- **The HTTP token and HTTPS proxy URL are hidden in the app configuration.** Use the eye icon to reveal them.
- **Large extracts are read in pieces of about 180 KB.** Adjust
  `max_extract_chunk_bytes` in the app options if a task needs to connect distant
  parts of a file. The app warns below 10,000 bytes. Merged results omit quotes of
  blank source lines and per-piece no-match messages, and the header flags pieces with
  excessive repetition. Repeated bad lines are kept once per piece.
- **Extract cost estimates use the size of the filtered input.** This avoids
  unnecessary confirmations when a job is expected to return only a few lines.
- **The app uses Home Assistant base image `3.24-2026.11.1`.**

### Added

- **Read the lines around a quote.** `eyes_result` with `around: N` shows saved
  masked context around checked extract quotes, including from plain text.
- **See model availability and what you paid.** The job header and `eyes_stats`
  explain why models were skipped. `eyes_stats {models: true}` shows paid prices
  by model and provider.

## 0.4.2 — 2026-12-17

### Fixed

- Secrets after another pair on a line, including inside quoted log messages, are
  now masked. All earlier versions could send them to the model unchanged. Rotate
  any secret you sent in this position.
- AWS access key ids and Slack tokens are masked even without a secret key name.
- Numeric token counters such as `token_count` stay readable; numeric passwords and
  tokens are still masked.
- Requests try the cheapest eligible ZDR endpoint first, with or without a price
  cap. That endpoint may be slower.
- HTML, EPUB chapters and mail no longer include pieces of a DOCTYPE internal
  subset (doclines 0.1.2). Declared entities are never read or expanded.

## 0.4.1 — 2026-12-12

- No change for Home Assistant: this release fixes two Windows-only problems of the
  desktop install (who can read the stored key file, and the installer started from
  PowerShell 7). The app is the same as 0.4.0 apart from the version number.

## 0.4.0 — 2026-12-12

- **Large logs.** Plain text files (logs, notes, CSV) are read line by line, and `grep`,
  `time` and line ranges are applied while reading, so a log of hundreds of megabytes
  works when a filter narrows it. New option `max_scan_bytes`: the largest plain text
  file the app reads (default 1 GiB). Web pages served as plain text are read the same
  way.
- **Cyrillic text that is not UTF-8.** New option `text_charset_fallback` (default
  `windows-1251`): plain text that is not valid UTF-8 is read in this charset instead of
  turning into `�`. Clear the option to switch it off.
- **Ask before an expensive job.** New option `confirm_over_usd` (default 0.25): a job
  whose expected cost is above it is refused before anything is spent, with the
  estimate, until the agent repeats it with `confirm: true`, so it asks you first. Clear
  the option to switch it off. `dry_run` shows the estimate.
- **Repeated lines folded.** The agent can pass `collapse: true` to send a run of
  near-identical log lines once, with a count.
- **Clear refusals.** A file that is too large names the limit and suggests a filter. A
  path from your computer (not on Home Assistant) gets an answer that the file is
  probably on your machine and how to install cheap-eyes locally next to your client;
  both can be connected at once, and the agent is told that this app reads files on the
  server only.
- **Requests over 1 MB get a proper 413 answer** instead of a dropped connection (seen
  with clients on Windows).
- The log has one line for each error answer (status 400 or above, except 404): method,
  status and reason, never the token or the request.
- With no price cap set, `eyes_stats` and each result say so and how to set it.
- Privacy policy linked from the documentation.
- MCP SDK 2.5.0.

**Update from 0.3:** your options, token and models stay as they are; the three new
options appear with their defaults. Plain text files are now limited by
`max_scan_bytes` (1 GiB) instead of 2 MB. Text that is not valid UTF-8 is now read as
windows-1251; clear `text_charset_fallback` to keep the old reading. A job expected to
cost over $0.25 now asks for confirmation.

## 0.3.0 — 2026-11-15

- **No token to make by hand.** With `http_token` empty, the app generates a token on
  the first start, writes it into the option (visible on the Configuration tab) and
  prints the connector path once in the log. Clear the option to get a new one. An
  install that already has a token keeps it, with the same connector URL.
- **No model ids to look up.** A fresh install has no models in its options: the first
  job picks the cheapest models that pass a built-in test job within the price cap and
  pins them. Existing installs keep their models and defaults exactly as they are.
- Refusals point to the app options (for example the `https_proxy` option when
  OpenRouter refuses your network).
- With a price cap set, requests go only to endpoints within it.
- `eyes_stats` shows the Node version and whether the proxy is in use.

## 0.2.1 — 2026-10-26

- Security updates of the libraries the app is built on (MCP SDK, zod, mail parser).
- Requests over 1 MB are refused.
- In mail with attachments, a page or slide shown to the model is always preceded by
  the name of the attachment it belongs to.
- Some malformed emails are read more completely.

## 0.2.0 — 2026-10-09

- Reads HTML, PDF (with a text layer), Word, RTF, PowerPoint, OpenDocument text and
  presentations, EPUB, FB2 and mail (EML, MSG) files, not only plain text. Refs name
  the page, slide, chapter or attachment of a line. Spreadsheets, scans and
  password-protected files are refused with the reason.
- Web pages: put an `https://` link in a job and the app fetches the page itself.
  Private and local addresses are always refused. New option `url_input` to turn it
  off, and an optional `url_contact` for sites that refuse fetches without a contact.
- Two new modes: `grep` (exact matches, no model, no cost) and `schema` (fill a JSON
  form from a document, with a quote for every value).
- The agent can read back the text the model was given (`eyes_result` with `source`)
  to verify a quote without file access.
- Longer answers by default; an answer cut by the output limit is retried in two
  halves.
- New field under **Default alias per mode**: `schema`, default `long` (empty = the `extract` alias).

## 0.1.0 — 2026-09-27

First release.

- Gives your AI agent three tools: `eyes_run` hands bulk reading of your files (logs,
  docs, notes, code) to a cheap model, `eyes_result` reads a stored result back, and
  `eyes_stats` shows spend, your key's status and the models in use.
- Every answer is checked against the source: invented quotes, wrong values and
  claims without a line reference are flagged before the agent relies on them.
- Secrets are masked before anything leaves Home Assistant: passwords, tokens and
  keys become `[token]`, `[key]` and similar.
- Only OpenRouter, and only providers with Zero Data Retention, which don't store your
  prompts.
- Results stay in the app and are served back through `eyes_result`, so the agent
  needs no file access; copying them into a folder is optional.
- Options for your key, models and daily budget, plus `https_proxy` for networks where
  OpenRouter needs a proxy. Models your OpenRouter Guardrails don't allow are skipped
  and marked `blocked by account`.

Full changelog: [CHANGELOG.md](https://github.com/st412m/cheap-eyes/blob/main/CHANGELOG.md)
