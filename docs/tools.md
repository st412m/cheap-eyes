# Tools

The three MCP tools: their inputs, what they return, how to page through a stored
result and its source text, and how async jobs and cancelling work. Read this when
calling the tools directly or when a client shows a parameter you don't recognise.

Tool schemas are sent to the client in every session, so there are exactly three and
their descriptions are short. Each tool carries a title and all four MCP hints:

| Tool | Title | readOnly | destructive | idempotent | openWorld |
|---|---|---|---|---|---|
| `eyes_run` | Run cheap reading job | false (writes results, exports) | false | false (each call is a new job and spend) | true (OpenRouter, URLs) |
| `eyes_result` | Read job result | false (`cancel`) | false | true | false |
| `eyes_stats` | Usage and models | true | false | true | true (OpenRouter key and model lists) |

## `eyes_run`

Runs one job: reads the files, masks, filters, chunks, calls the model and checks the
answer (the steps are in [internals](internals.md#how-it-works)).

| Input | Meaning |
|---|---|
| `task` | What to look for or write. Masked like file content. Required for `extract`, `draft`, `edits`; optional for `grep` (a label in the header) and `schema` (extra instructions). |
| `mode` | `extract`, `draft`, `edits`, `grep` or `schema` (see [checks](checks.md) and below). |
| `schema` | Mode `schema` only: the fields to fill (see [mode schema](#mode-schema)). |
| `model` | Alias, or `auto` (the picked models); default `defaults[mode]` (`schema` falls back to `defaults.extract`), or `auto` when the settings name no models. Raw ids only with `allow_raw_model_ids`. |
| `files` | Absolute paths or globs inside `read_roots`, or `http(s)` URLs. `#L100-L400` range on a single file. HTML, PDF, Word, RTF, PowerPoint, OpenDocument text and presentations, EPUB, FB2 and mail are read as text; spreadsheets are refused: see [formats](formats.md). |
| `grep` | `{pattern, context = 3, ignore_case}` — send only matching windows. Runs in a worker, 5 s per batch of lines. Required for mode `grep`. A plain text file is filtered while it is read, so a file far over `max_job_bytes` passes when the matches fit ([file size limits](configuration.md#file-size-limits)). |
| `time` | `{since, until, tz}` (ISO 8601) — keep log lines whose timestamp is in the window. Continuation lines (tracebacks) stay with their stamped line; a file with no recognised timestamp is an error. Recognises ISO 8601, `YYYY-MM-DD HH:MM:SS[.mmm]`, syslog `Mon DD HH:MM:SS` and journalctl short-iso. |
| `collapse` | `true`: a run of consecutive kept lines that are equal once digits, hex runs (6+ characters), UUIDs and timestamps are normalised is sent once, followed by `… repeated N more times (lines A–B)`. See [collapse](#collapse). Default `false`. |
| `export_to` | Also copy the result here (inside `write_roots`). |
| `overwrite` | Replace an earlier export of this server at that path. |
| `max_tokens` | Output cap per chunk, capped by the model's ZDR limit. Default per mode: `extract` 16000, `schema` 8000, `draft` and `edits` 4096. Always sent, so the budget reservation is a real ceiling. |
| `dry_run` | Run steps 1–4, store the exact request bodies as the result, call no model (only the public ZDR list is fetched to size the chunks). This is how you audit what would be sent. The header shows the [cost estimate](#cost-estimate-and-confirm). |
| `confirm` | `true`: run even when the estimated cost is over `confirm_over_usd`. See [cost estimate and confirm](#cost-estimate-and-confirm). |
| `async` | Return the result id at once; poll `eyes_result`. |

In mode `grep`, `dry_run` is refused and `async` is ignored (the job finishes at
once).

### Collapse

`collapse: true` folds repeated lines after masking and the filters (`#L`, `time`,
`grep` with its context), before the lines are numbered for the model. Two kept lines
fold when they are next to each other in the file and equal once these are replaced:
UUIDs, timestamps (ISO 8601 and syslog `Mon DD HH:MM:SS`), hex runs of 6 or more
characters with a digit (`0x7ffe12ab`, hashes), and every other run of digits. The
first line of a run is sent with its own number; the rest are not sent:

```text
L2| 2026-09-26 10:00:01 WARN retry 1 for job [uuid]
… repeated 4 more times (lines 3–6)
L7| 2026-09-26 10:00:06 ERROR gave up
```

Lines on two sides of a `grep` gap never fold together, and a run stops at a page or
section marker of a document. The header shows `collapse: N lines folded into M` (N
lines in M runs, first lines included); `check.json` has the same under
`filters.collapse` and per file `lines_folded` and `runs_folded`. Refs keep the
file's line numbers: a quote or ref to a folded line (L4 above) is checked against the
run's first line, the text the model saw. Mask counts cover only the lines sent. A
large repetitive log that is over `max_job_bytes` may fit with `collapse`.

### Extract chunks

`extract` reads large inputs in smaller pieces to help the model find matching
lines throughout the input. Each call sees one piece, so it can miss a connection
between two distant parts of a file. The default target is 180,000 rendered UTF-8
bytes per piece. See [extract chunk size](configuration.md#extract-chunk-size)
to change it. The model's context can require smaller pieces.

### Cost estimate and confirm

Before any model call the server estimates the job on its primary model:

- **input tokens**: UTF-8 bytes / 3 of the system prompt, the task and each chunk (the
  same estimate that sizes the chunks; conservative for Cyrillic);
- **low**: the input tokens at the cheapest ZDR prompt price of the model (within the
  price cap), no output;
- **expected**: the input, estimated output and each request at the mean ZDR prices
  within the price cap. For `extract`, the estimate assumes an answer of about 6% of
  the kept text, with a small-input floor up to 2,000 tokens. A task asking for most
  lines can cost up to **high**. Other modes use the full output allowance per chunk.
  See [how the estimate is calculated](models.md#the-cost-estimate).
- **high**: per chunk, the input at the highest ZDR prompt price plus
  `max_completion_tokens` at the highest completion price, plus the per-request price;
  within the configured input and output price caps. This bounds the planned
  primary calls at the estimated input size. The daily budget reserves the
  corresponding upper bound for each actual call, including retries, re-splits
  and fallbacks.

`dry_run` shows it in the header — `est. cost low $0.0012 / expected $0.0210 / high
$0.0480 on vendor/model; 2 chunks, ~14000 input tokens, 41000 kept bytes` — and in
`check.json` under `estimate` (`kept_bytes`, `input_tokens`, `chunks`, `model`, `low`,
`expected`, `high`, `max_completion_tokens`, `confirm_over_usd`, `method`, and
`expected_completion_tokens` for `extract` when prices are available). Before the
models are picked only the upper end within the built-in cap is known (`est. cost up to
…`).

A job whose **expected** cost is over `confirm_over_usd` (default $0.25; see
[configuration](configuration.md#fields)) is refused before any model call and before a
result is created. The upper end is shown, not compared: on a model with one expensive
ZDR endpoint among cheap ones it would ask for confirmation on jobs that cost far less.

```text
confirm needed: est. cost low $0.0040 / expected $0.2900 / high $0.4900 on vendor/model; 1 chunk, ~2900 input tokens, 8400 kept bytes; the expected cost is over confirm_over_usd $0.2500. To run it, call eyes_run again with the same arguments plus "confirm": true; to make it cheaper, narrow the input with grep, time, a #L range or collapse: true
```

When no expected cost is known (a `dry_run` before the models are picked), the upper
estimate stands in for it and the header says the real run *may* need `confirm`; the
real run compares the expected cost of the model it picks.

The agent can show you the estimate and repeat the call with `confirm: true`. A lower
`max_tokens` can lower the estimate when it limits the output allowance. `confirm` does not lift
`daily_budget_usd`: a confirmed job is still refused when its reservation (the upper
end) does not fit the day's budget. Mode `grep` costs nothing and never needs it.

### A chunk cut short

If the model response times out, including while its body is being read, the
server moves the chunk to an eligible fallback if available. A dropped connection
is retried. Estimated prompt charges for these failed calls count toward the daily
budget. When a model stops a chunk on `finish_reason: "length"` in `extract`, `edits` or
`schema`, the server splits that chunk in two by lines (with the usual 5-line
overlap) and runs both halves once. A half that is cut again is marked truncated. The
header says `re-split after truncation: N chunk(s)`; the cut answer is dropped, its
cost counts. An explicit `max_tokens` replaces the per-mode default but keeps the
re-split.

### URL input

A `files` entry starting with `http://` or `https://` is fetched by the server; the
page never passes through the agent's context. Other schemes (`file://`, `ftp://`)
and a `#L…` range on a URL are refused. With `url_input: false` in the config every
URL is refused.

- Only ports 80 and 443; no cookies, no credentials, `User-Agent:
  cheap-eyes/<version> (+https://github.com/st412m/cheap-eyes)`, or with config
  `url_contact` set `cheap-eyes/<version> <url_contact>`, on every request and
  redirect.
- At most 5 redirects, each one checked again; `url_timeout_s` (30) for the whole
  fetch; `max_url_bytes` (10 MB) counted while streaming, after decompression too —
  over it the URL is refused, never truncated.
- Plain text is read as a stream, like a local text file: a body served as
  `text/plain`, `text/markdown`, `text/csv`, `text/tab-separated-values`, `text/x-log`,
  `application/json` or `application/x-ndjson` whose content is plain text (not HTML,
  a PDF or UTF-16) goes line by line through `grep`, `time` and masking while it
  arrives, and only the kept lines are held. Its cap is `max_scan_bytes` (1 GiB), not
  `max_url_bytes`; over it the URL is refused as soon as the body crosses it.
  `url_timeout_s` then limits the wait for the response headers and each gap between
  chunks, not the whole download. The charset is the one in `Content-Type`, otherwise
  as for files ([charset](configuration.md#charset-of-plain-text)). Its source copy
  holds the lines sent.
- Private, loopback, link-local and other local addresses are refused, before the
  request and at connect time: see [URL fetch](security.md#url-fetch).
- Content types read: `text/html`, `application/xhtml+xml`, `text/plain`,
  `text/markdown`, `text/csv`, `text/tab-separated-values`, `text/x-log`,
  `application/json`, `application/x-ndjson`, `application/pdf`, the Word types
  (DOCX, DOCM, DOTX, DOTM, DOC), `application/rtf`, `text/rtf`, the PowerPoint types
  (PPTX, PPTM, POTX, POTM, PPSX, PPT), the OpenDocument text and presentation types
  (ODT, OTT, ODP, OTP), `application/epub+zip`, `application/x-fictionbook+xml`,
  `message/rfc822` and `application/vnd.ms-outlook`. Anything else is refused by type:
  spreadsheet types, archives, a PDF served as `application/octet-stream`. Then the
  format is detected from the content as for files; the extension of the final URL
  path and the content type break ties (`message/rfc822` makes a message).
- The name in refs is `host/path` without the query, at most 80 characters (cut in
  the middle with `…`); two URLs with the same name become `url/host/path`, then
  `#u2/host/path`.
- Masking applies as to files. The full URL (query values masked) and the final URL
  after redirects are kept in the [sources index](results.md#source-copies); the usage
  log records the host and the size only.
- Fetching costs nothing; the model call is reserved as usual.

### Mode `grep`

No model, no OpenRouter call, no key needed, cost 0. The same input pipeline runs
(formats, URLs, range, time window, masking before grep); the result is the matched
windows as a model would see them, with a `=== file: name ===` header for every file,
`L123|` prefixes and the place on lines inside a page, slide, chapter or attachment
(`L123 (p.12)|`, `L40 (slide 3)|`; see [formats](formats.md#places-in-refs)). The header gives the
matches per file and the total lines, and frames the first 20 lines as
`--- source text (masked) ---`. The result is stored and paged like any other; it has
no check report. The usage log records it with cost 0 and `model: null`.

### Mode `schema`

Fills a JSON schema from the input, with a ref and a verbatim quote for every field.

The schema is a JSON object (or a JSON string of one). A leaf is a description,
optionally starting with a type hint (`string`, `number`, `integer`, `boolean`, `date`,
`datetime`, `time`) before `—`. Nested objects are allowed; a list is a one-element
array holding the item template. At most 60 leaves (a list template counts once) and
depth 4 (each key and each list level is a step).

```json
{
  "customer": "string — the buying organisation",
  "max_contract_price_rub": "number — НМЦК",
  "contract_execution_deadline": "date",
  "items": [{ "name": "string", "quantity": "number" }]
}
```

The answer mirrors the schema. Every leaf is `{"value": …, "ref": "L123", "quote":
"…"}` (`"name:L5"` with several files, `"L10-L14"` for a range), or `{"value": null,
"reason": "NOT IN INPUT"}`. An unfilled template placeholder (`[insert …]`, `____`,
`XX.XX.XXXX`) counts as absent; the rule is in the prompt, the server does not filter
values. Two different values for one field come back as
`{"value": [v1, v2], "conflict": true, "refs": [...], "quotes": [...]}`.

Each chunk answers the whole schema; the server merges them. For a single field the
first non-null value wins; values that differ after normalisation (whitespace, NFC,
trailing `.` `,` `;` `:` and enclosing quotes ignored, numbers with `,` `.` or space
separators) become a `conflict`, and values equal after it are one value with all
their refs, also when the model reported them as a conflict. Lists are concatenated; an
item is dropped as a duplicate only when its values and its refs are the same, so equal
rows on different lines stay separate. An answer that is not JSON gets one repair (text outside the
outer braces cut, trailing commas removed); if it still fails, the chunk is `failed` in
the check report, never dropped silently. The result is the merged JSON in a
` ```json ` block. Per-field checks are described in [checks](checks.md#schema--fields-with-refs-and-quotes).

### The header

`eyes_run` returns a header of at most ~4 KB: result id, alias and model id used, files
and chunks, tokens, cost, masks per pattern, truncated and re-split chunks, the check
summary with the first problems, warnings such as `pages without text layer`, and the
first 20 lines of the result framed as `--- untrusted model output ---` … `--- end ---`
(`--- source text (masked) ---` for grep). Refs show the place of their line:
`L123 (p.12)`, `L40 (slide 3)`. The full text stays in the results store; read it with
`eyes_result`.
The header lists unusable IDs and their reasons. A fallback can be too small for
some of the primary model's planned chunks. The dry run reports the same facts
where available, and the saved status carries them forward.
Examples are in [checks](checks.md).

## `eyes_result`

`{id, offset?, limit?, grep?, around?, check?, source?, full?, cancel?}`.

- A bare id gives the status (`running`, `done`, `failed`, `cancelled`,
  `interrupted`) and the header.
- `offset`/`limit` pages through the stored result, at most 200 lines and 16 KB per
  call.
- `grep` returns matching lines with their numbers.
- `around: N` (1 to 20) adds masked source context to the selected `extract`
  result lines. It marks quoted lines with `>`, merges touching windows and shows
  document places, filtered gaps, folded repeats and reasons for rejected quotes.
  The full answer fits within 200 lines and 16 KiB, including its frame. An
  oversized first window is clipped and the quote takes priority over its
  neighbours. `next offset` advances by result lines, or by matches with `grep`.
  This uses saved excerpts or source copies and makes no model call. If excerpt
  storage fails, the header warns and the result remains available by offset.
- `check: true` returns the check summary and the items that are not `ok` (bad,
  flagged, partial, not in input, quote mismatch, bad ref, value not in quote, null,
  conflict, failed), each text field cut to 200 characters. `check: "all"` returns every
  item.
- `source: "<name>"` pages the stored source text of that input instead: the
  extracted, masked text numbered exactly as the model saw it, with its markers.
  `offset` is the line number in that source; `grep` searches it. Framed as
  `--- source text (masked) ---`. Kept for every file that is not plain text, every
  URL, and every input of a `schema` job. For plain-text `extract` jobs, `source`
  directs you to `around` for the stored excerpts. See [source copies](results.md#source-copies).
- Lines longer than 400 characters are cut in paged and grep views with
  ` … (+N chars)`; `full: true` shows them whole (the 16 KB cap still applies).
- `cancel: true` aborts a running job.

**Line numbers are 1-based everywhere.** `offset` starts at 1 (the default), and page
ranges, grep numbers and `next offset` equal the `result_line` of the check report, so
`{id, offset: <result_line>, limit: 1}` shows the line a check item points to. To
check an extract quote, use `{id, offset: <result_line>, limit: 1, around: 3}`.

Results are files, so ids survive restarts; a job cut by a restart reports
`interrupted`.

### Async jobs and cancelling

With `async: true`, `eyes_run` returns the result id at once and runs the job in the
background. Poll it with `eyes_result {id}`; the status shows `running` and the
progress in chunks until it is done. `eyes_result {id, cancel: true}` aborts it.

## `eyes_stats`

When the last sign-in failed, first one line saying why. Then what is missing (read
roots, the key), each with what to do (on a local server without a key, the
[sign-in link](installation.md#sign-in-from-the-chat), or proxy advice instead when
OpenRouter refuses this network); then spend and
jobs today (UTC day) and all time, by alias and model id (grep jobs as
`(grep, no model)`), with the probes of the model pick on a line of their own; the
local budget state; the runtime line (`runtime: Node <version>; proxy: <state>`, with
the application when the Node is built into one, such as Claude Desktop; the proxy with
where it came from and its login masked); `key source:` (`env CHEAP_EYES_OPENROUTER_KEY`, `stored file <path> (from
the sign-in)` or `none`; never the key); the key's status from OpenRouter (`limit`,
`limit_remaining`, `limit_reset`, `usage_daily`). Without `models: true`, each
alias with an unusable ID gets a line naming the reason and the current usable
ID, using the cached model lists. If the account list is unavailable, the report
still shows known ZDR and price exclusions and says account blocks were not
checked. `models: true` adds the
[model table](models.md#choosing-models), starting with the default alias per mode or
the pin with its probes. It also shows all-time job charges by model and provider,
including calls, tokens, cost and the blended USD price per million input and output
tokens for measured charges. Estimates have separate rows. Legacy records without
a model split keep their full cost and tokens once. `candidates: {min_context,
max_price_in}` adds up to 10 cheap ZDR models your account may use.
