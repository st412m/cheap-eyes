# Results, export and cleanup

Where the server keeps every result, what it logs, how to export a copy into your own
folders, and how old results and exports are cleaned up. Read this when choosing an
export folder or a retention setting.

## The results store

A remote client may have no file access at all (claude.ai reads no files unless you
also run a filesystem MCP), so the server keeps every result itself and serves it back
through [`eyes_result`](tools.md#eyes_result). Writing into your folders is optional.

| Install | Results store |
|---|---|
| npx / global, Windows | `%LOCALAPPDATA%\cheap-eyes\results\` |
| npx / global, Linux/macOS | `~/.local/state/cheap-eyes/results/` |
| Docker | `/data/results` in the `/data` volume |
| Home Assistant app | `/data/results` inside the app (excluded from HA backups) |

Each job is `<id>.md` + `<id>.check.json`, id `YYYY-MM-DD_HHMMSS-<mode>-<hash>` (UTC),
plus `<id>.sources/` when it keeps [source copies](#source-copies) or quote excerpts.

## Source copies

For every input that is not plain text, every URL, and every input of a `schema`
job, the result keeps the text the model was given, so a quote can be checked later
without the original file or page:

| File | What it holds |
|---|---|
| `<n>.txt` | The extracted, normalised, masked text, numbered exactly as sent (`L12\| …`), with the page and section marker lines. |
| `<n>.json` | The marker lines, the page table of a PDF (`page_starts`) and the sections (`sections`: `kind`, `n`, `label`, `start`, `end`, 1-based lines, `end` inclusive) that give the places in refs. |
| `index.json` | Per source: `name`, `kind` (`file` or `url`), the path or the URL (query values masked), the final URL after redirects, content type, format, `encoding` (the charset of text) and `encoding_note` (why it is not UTF-8: `fallback: not valid UTF-8` or `Content-Type`), size, sha256 of the raw input, fetch time, pages, lines. |

`eyes_result {id, source: "<name>"}` pages and greps it (see
[tools](tools.md#eyes_result)). A plain local text file of a `schema` job, and a URL
served as plain text, are read as a stream, so the copy holds
the lines sent to the model, with their own numbers; `index.json` gives `lines_kept` when not every line was sent, and
`lines` is `null` when a `#L` range stopped the reading (the sha256 still covers the
whole file). Source copies and quote excerpts are pruned with their result and count toward
`results_max_mb`.

### Quote excerpts

`eyes_result {id, around: 3}` shows the saved masked lines around checked `extract`
quotes, including quotes from finished chunks of failed or cancelled jobs. Plain
local text keeps only the lines the job kept within 20 source lines on either side
of each quote. It stores each line once, even when windows touch or overlap. The
UTF-8 excerpts are in `<id>.sources/around-<n>.txt`. The `around.json` index maps
them to their original line numbers and records folded repeats. For small inputs
the index goes in the result metadata if storing it beside the excerpts would
exceed the kept-text byte count. For documents and URLs the
same index points to the existing masked copies and records which lines and folds
the job kept. Filtered lines appear as gaps. The original source is never reopened
when reading these excerpts.

## The usage log

The usage log `usage.jsonl` next to the results store holds times, aliases, model ids,
file names and sizes (for a URL only the host), tokens, cost and check counts. It
contains no task text, source text or model output. New records break out calls,
tokens and cost by actual model and provider, with separate estimated charges.
Providers omitted by OpenRouter stay unnamed. Re-split calls count even when their
answers were replaced. Bench runs are logged like any `eyes_run`. `eyes_stats`
and the model table read this log.

## Export

Off by default. With `write_roots` set, a call's `export_to` or the config's
`export_dir` puts a copy of the result and its check report there. The target must lie
inside `write_roots` after `realpath`; symlinks, dotfiles and anything under
`.vault-trash/` are refused; new files are created exclusively and recorded in
`exports.jsonl`; `overwrite: true` works only for a file this server wrote. The server
writes nowhere else.

## Cleanup

Cleanup is your choice. The results store is the server's own cache and is always
pruned (`results_retention_days`, then oldest first above `results_max_mb`; at start
and hourly). Exports are yours: with `export_retention_days: 0` (default) the server
never deletes them; with `N` it deletes its own exports older than N days, and only
if their size and mtime still match the manifest — a file anyone edited is kept.
Nothing else is ever deleted.
