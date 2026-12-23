# Internals

How a job runs from files to a checked result, and how to develop and test
cheap-eyes. Read this before sending a patch.

## How it works

The server, not the model, reads the files, masks secrets, numbers lines, filters and
chunks the input, calls the model and then mechanically checks the answer against the
source: every quote, every line reference, every concrete value. The agent gets back a
short, checked result instead of thousands of lines in its own context.

The core is generic — it knows nothing about any particular wiki, app or home setup —
and talks to the OpenRouter API directly; there is no agent loop.

For every `eyes_run` call:

1. **Files.** Absolute paths or globs inside your `read_roots` (see
   [read roots and paths](security.md#read-roots-and-paths)), or URLs fetched behind
   the [address guard](security.md#url-fetch).
2. **Read.** The format is detected from the content by the doclines package. Plain
   text: UTF-8, UTF-16 (by BOM) or the configured charset fallback, with lines as in
   the file. Every other format: extracted
   to lines in a worker thread with a timeout, normalised, section markers kept (see
   [formats](formats.md)).
   Original line numbers are kept; then an optional line range (`file.log#L100-L400`),
   time window (log timestamps) and grep (matching windows only, gaps marked).
3. **Mask.** Secrets become `[uuid]`, `[key]`, `[id]`, `[token]` — always, not
   switchable per call — in the file lines *and* in the task (see
   [secret masking](security.md#secret-masking)). Grep runs on the masked text.
4. **Number and chunk.** Lines go out as `L123| text` (`name:L123| text` for several
   files). The chunk budget uses 40% of the model's context or the provider's
   prompt limit, whichever is smaller, and accounts for the system prompt and task.
   `extract` also applies `max_extract_chunk_bytes` to the rendered UTF-8 text,
   including line numbers, file headers, document markers and overlap. A line
   that exceeds the byte target has its own chunk if it fits the context budget.
   A chunk starts with up to five lines from the preceding input in that file,
   space permitting. Lines and file headers stay whole.
5. **Call** `POST https://openrouter.ai/api/v1/chat/completions` with Zero Data
   Retention required (`provider: {zdr: true, data_collection: "deny", sort: "price"}`)
   and prompt compression off. The cheapest eligible endpoint is tried first, with or
   without a price cap, and may be slower than other endpoints. Bench runs can omit
   the sort. Network failures, HTTP 408, 429 and 5xx are retried before moving to
   the next eligible model. A local timeout skips directly to the fallback.
   The timeout covers both headers and body. A chunk
   cut by `finish_reason: "length"` in `extract`, `edits` or `schema` is split in two
   and retried once. Mode `grep` stops before this step.
6. **Check** the answer against the lines that were in that chunk (see
   [checks](checks.md)), store the result, return a header of at most ~4 KB (see
   [tools](tools.md#the-header)).

## Development

```sh
npm install
npm test                          # node --test; no network: fetch throws in spawned servers
node tools/scan-secrets.mjs       # repository hygiene, also run by CI
node tools/check-release.mjs      # one version everywhere, server.json limits; also run by CI
CHEAP_EYES_LIVE=1 CHEAP_EYES_OPENROUTER_KEY=<OPENROUTER_KEY> npm test   # adds the live tests
```

The live tests make real calls to OpenRouter and spend a fraction of a cent. They run
only with both variables set.

`tools/scan-secrets.mjs` fails on anything the masker would mask and on private LAN
addresses; `test/fixtures/` is skipped, and the rules for code files and the
`scan-secrets:allow` markers are described at the top of the script. The LAN check
has no opt-out: code and tests that need such an address build it from octets.

Format fixtures (`test/fixtures/formats/`, with `fixtures.json` listing what each must
and must not yield) are generated outside the repository and committed as binary
files; `test/bench/` is the synthetic [bench](bench.md) suite.

`tools/check-release.mjs` checks that `package.json`, `server.json` (its version and
`packages[0].version`), `manifest.json`, the app's `config.yaml` and `Dockerfile`, the
root `Dockerfile`, the image line of `compose.example.yaml` and the `docker run` lines
of `README.md` and `docs/installation.md` carry one version, that
`server.json` stays within the MCP Registry limits, and that `manifest.json` names the
three tools of `src/tools.js`, the entry point of `package.json`, no `HTTPS_PROXY`, and
a 512×512 `icon.png`. `tools/pack-mcpb.mjs` builds the Claude Desktop extension from an
`npm pack` tarball.

Run `node tools/check-upstream.mjs` from the checkout after installing its
dependencies. The image workflow runs it after release consistency and before
building the image. The check looks up the latest release in the image's Node
major and checks that Docker Hub has the matching tag. It audits both the
committed and freshly resolved npm trees without optional dependencies. It
reports changes in the fresh tree and compares newer direct dependencies with
their pinned or locked versions.

The script asks the local MCP handler which revisions it supports and compares
the answer with the latest published spec revision. The local request runs
in-process. The upstream lookups and npm audit need network access. Set
`GITHUB_TOKEN` to authenticate the GitHub lookup when needed. Errors fail the
check, while version and lockfile warnings are printed for review.
