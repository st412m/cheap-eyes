// What a person does about a refusal, built from the environment the server runs in:
// the settings UI of the launcher when there is one (named by CHEAP_EYES_SETTINGS_UI),
// else the environment variable the value came from, else `cheap-eyes set`. Every refusal text that names
// a setting ends with one of these. Never a secret: no key, token or proxy URL.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { envValue } from './config.js';

const ENV_OF = {
  read_roots: 'CHEAP_EYES_READ_ROOTS',
  daily_budget_usd: 'CHEAP_EYES_DAILY_BUDGET_USD',
  confirm_over_usd: 'CHEAP_EYES_CONFIRM_OVER_USD',
  max_scan_bytes: 'CHEAP_EYES_MAX_SCAN_BYTES',
  text_charset_fallback: 'CHEAP_EYES_TEXT_CHARSET_FALLBACK',
};

// The proxy a stdio launcher passes (src/stdio-proxy.js), and how it was switched on:
// 'in-process' or 'restart'. PROXY_SOURCE_ENV names where a proxy switched on that way
// came from when it is not CHEAP_EYES_HTTPS_PROXY: the https_proxy setting of a file.
export const PROXY_ENV = 'CHEAP_EYES_HTTPS_PROXY';
export const VIA_ENV = 'CHEAP_EYES_PROXY_VIA';
export const PROXY_SOURCE_ENV = 'CHEAP_EYES_PROXY_SOURCE';
export const PROXY_SETTING = 'https_proxy';

// A proxy URL as it may be shown: scheme, host and port; a login in it becomes ***:***.
// Never the raw value: what is not a URL is shown as such.
export function maskProxyUrl(v) {
  let u;
  try {
    u = new URL(String(v ?? '').trim());
  } catch {
    return '(not a URL)';
  }
  const login = u.username || u.password ? '***:***@' : '';
  return `${u.protocol}//${login}${u.host}`;
}

// The settings file supplied the proxy in force (switched on by src/stdio-proxy.js).
export function proxyFromSettings(env = process.env) {
  return typeof env[PROXY_SOURCE_ENV] === 'string' && env[PROXY_SOURCE_ENV].startsWith(`${PROXY_SETTING} in `);
}

// How a person runs a cheap-eyes command here: the launcher of an install made by the
// install scripts (install/, src/clients.js), which put nothing on PATH, else
// `cheap-eyes`. Quoted for PowerShell or sh when the path needs it.
let commandMemo = null;
export function cliCommand({ cliFile = fileURLToPath(new URL('./cli.js', import.meta.url)), platform = process.platform, exists = fs.existsSync } = {}) {
  const memo = arguments.length === 0;
  if (memo && commandMemo) return commandMemo;
  const api = platform === 'win32' ? path.win32 : path.posix;
  const src = api.dirname(cliFile);
  const pkg = api.dirname(src);
  const modules = api.dirname(pkg);
  const dir = api.dirname(modules);
  let cmd = 'cheap-eyes';
  if (api.basename(src) === 'src' && api.basename(pkg) === 'cheap-eyes' && api.basename(modules) === 'node_modules' && exists(api.join(dir, 'install.json'))) {
    const launcher = api.join(dir, platform === 'win32' ? 'cheap-eyes.cmd' : 'cheap-eyes');
    if (platform === 'win32') cmd = /^[A-Za-z0-9_.:\\/-]+$/.test(launcher) ? launcher : `& "${launcher}"`;
    else cmd = /^[A-Za-z0-9_.,:/@%+=-]+$/.test(launcher) ? launcher : `'${launcher.replace(/'/g, `'\\''`)}'`;
  }
  if (memo) commandMemo = cmd;
  return cmd;
}

// Node's fetch honours HTTPS_PROXY only with NODE_USE_ENV_PROXY=1 or --use-env-proxy
// (Node >= 22.21 / 24). The proxy URL is never printed: it may carry credentials.
export function proxyState(env = process.env, execArgv = process.execArgv, nodeVersion = process.versions.node) {
  if (!env.HTTPS_PROXY && !env.https_proxy) return 'direct';
  const on =
    env.NODE_USE_ENV_PROXY === '1' || /(?:^|\s)--use-env-proxy(?:\s|$)/.test(env.NODE_OPTIONS ?? '') || execArgv.includes('--use-env-proxy');
  if (!on) return 'direct (HTTPS_PROXY is set, but without NODE_USE_ENV_PROXY=1 Node ignores it)';
  const [major, minor] = nodeVersion.split('.').map(Number);
  if (major === 22 && minor < 21) return `direct (HTTPS_PROXY is set, but Node ${nodeVersion} < 22.21 ignores it)`;
  return 'HTTPS_PROXY set';
}

// proxyState, plus where the proxy came from (CHEAP_EYES_HTTPS_PROXY, the https_proxy
// setting, or the environment) and the proxy itself with any login masked.
export function proxyDescription(env = process.env, execArgv = process.execArgv, nodeVersion = process.versions.node) {
  const state = proxyState(env, execArgv, nodeVersion);
  if (state !== 'HTTPS_PROXY set') return state;
  // Node prefers the lower-case variable when both are set.
  const value = env.https_proxy || env.HTTPS_PROXY;
  const source = env[PROXY_SOURCE_ENV] || (env[VIA_ENV] ? PROXY_ENV : envProxyName(env));
  const via = env[VIA_ENV] === 'in-process' ? ', switched on in this process' : env[VIA_ENV] === 'restart' ? ', in a restarted process' : '';
  return `HTTPS_PROXY set (from ${source}${via}): ${maskProxyUrl(value)}`;
}

// The proxy of the environment that takes precedence over the https_proxy setting:
// CHEAP_EYES_HTTPS_PROXY, or an HTTPS_PROXY Node uses. An HTTPS_PROXY that Node ignores
// (no NODE_USE_ENV_PROXY, as a desktop app passes its system proxy) does not count.
export function envProxySource(env = process.env, execArgv = process.execArgv, nodeVersion = process.versions.node) {
  if (envValue(env, PROXY_ENV)?.trim()) return `env ${PROXY_ENV}`;
  if (proxyFromSettings(env)) return null;
  if (proxyState(env, execArgv, nodeVersion) === 'HTTPS_PROXY set') return envProxyName(env);
  return null;
}

// Which of the two variables carries the proxy (on Windows they are one variable).
function envProxyName(env) {
  return env.https_proxy && env.https_proxy !== env.HTTPS_PROXY ? 'env https_proxy' : 'env HTTPS_PROXY';
}

// The runtime and the proxy path, for eyes_stats and the start lines: a Node built into
// an application (Electron) is named as such. Never the proxy URL.
export function nodeRuntime(versions = process.versions) {
  return versions.electron ? `Node ${versions.node} (built into an application: Electron ${versions.electron})` : `Node ${versions.node}`;
}

export function runtimeLine(env = process.env, versions = process.versions, execArgv = process.execArgv) {
  return `${nodeRuntime(versions)}; proxy: ${proxyDescription(env, execArgv, versions.node)}`;
}

// The settings UI of the Docker image: settings are variables of the container and
// folders are mounts, so the texts below name the variable or the mount.
export const CONTAINER_UI = 'the environment of the container';
const RECREATE = 'then recreate the container (docker compose up -d, or docker run again)';
const CONTAINER_ENV = (name, value) => `set ${name}=${value} in the environment of the container (docker run -e, or environment: in compose.yaml), ${RECREATE}`;

export function settingsUi(env = process.env) {
  return envValue(env, 'CHEAP_EYES_SETTINGS_UI') ?? null;
}

// The settings UIs of the Claude Desktop extension and the Home Assistant app, which
// have a proxy setting of their own.
export const EXTENSION_UI = 'the extension settings in Claude Desktop';
export const HA_APP_UI = 'the app options in Home Assistant';

// Where the proxy is set in a settings UI.
export function proxySetting(ui) {
  if (ui === EXTENSION_UI) return `the Proxy field in ${ui}`;
  if (ui === HA_APP_UI) return `the https_proxy option in ${ui}`;
  return `the proxy setting in ${ui}`;
}

/**
 * The action for one setting. `loaded`: the result of loadConfig (or any object with
 * `settingsUi` and `sources`); a bare ctx without them gets the `cheap-eyes set` form.
 */
export function settingAction(field, loaded = {}, example = '<value>') {
  const ui = loaded.settingsUi;
  if (ui === CONTAINER_UI) {
    if (ENV_OF[field]) return CONTAINER_ENV(ENV_OF[field], field === 'daily_budget_usd' || field === 'confirm_over_usd' ? '<usd> (or off)' : example);
    return `mount a settings file into the container, set CHEAP_EYES_CONFIG to its path inside the container and set ${field} in it, ${RECREATE}`;
  }
  if (ui) return `set ${field} in ${ui}`;
  const src = loaded.sources?.[field];
  if (typeof src === 'string' && src.startsWith('env ')) return `change the environment variable ${src.slice(4)} where the server is started, and restart it`;
  if (src === 'arguments') return `change the arguments the client starts cheap-eyes with, and restart it`;
  return `run \`cheap-eyes set ${field} ${example}\` and restart the server`;
}

// max_price_usd_per_mtok: the extension and the Home Assistant app have two fields for
// it, the container two variables (the extension passes its fields as the same
// CHEAP_EYES_MAX_PRICE_IN / _OUT).
export function capAction(loaded = {}) {
  const ui = loaded.settingsUi;
  if (ui === EXTENSION_UI) return `fill both Price cap fields (in and out, USD per 1M tokens) in ${ui} and restart the server`;
  if (ui === HA_APP_UI) return `fill both halves of Price cap (USD per 1M tokens) in ${ui} and restart the app`;
  if (ui === CONTAINER_UI) return `set both CHEAP_EYES_MAX_PRICE_IN=<usd> and CHEAP_EYES_MAX_PRICE_OUT=<usd> (USD per 1M tokens; both or neither) in the environment of the container (docker run -e, or environment: in compose.yaml), ${RECREATE}`;
  if (ui) return settingAction('max_price_usd_per_mtok', loaded);
  return 'run `cheap-eyes set max_price_usd_per_mtok <in> <out>` (USD per 1M tokens, e.g. `cheap-eyes set max_price_usd_per_mtok 1 4`) and restart the server';
}

// A folder as one shell word: double quotes for PowerShell or cmd, single quotes for sh,
// only when it needs them.
export function shellWord(s, platform = process.platform) {
  if (platform === 'win32') return /^[A-Za-z0-9_.:\\/-]+$/.test(s) ? s : `"${s}"`;
  return /^[A-Za-z0-9_.,:/@%+=-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}

// read_roots: the same order, worded for adding a folder (`dir`, when the refusal knows
// it); when the default project folder was refused, why, and the other way to get one.
// For a local install the command names the launcher of the install scripts.
export function rootsAction(loaded = {}, delimiter = path.delimiter, dir = null, { command = cliCommand(), platform = process.platform } = {}) {
  const ui = loaded.settingsUi;
  const folder = dir ? `the folder ${dir}` : 'a folder';
  if (ui === CONTAINER_UI) {
    const base = loaded.config?.read_roots?.[0] ?? '/input';
    // A path in a job is a path inside the container: the folder named there means nothing on the host.
    return `mount a folder of the host under ${base} (docker run -v /folder/on/host:${base}/name:ro, or a volumes: line in compose.yaml), ${RECREATE}`;
  }
  if (ui) return `add ${folder} to read_roots in ${ui}`;
  const src = loaded.sources?.read_roots;
  if (src === `env ${ENV_OF.read_roots}`) {
    return `add ${folder} to the environment variable ${ENV_OF.read_roots} (separator "${delimiter}") where the server is started, and restart it`;
  }
  if (src === 'arguments') return `add ${folder} to the arguments the client starts cheap-eyes with, and restart it`;
  const d = loaded.defaultRoot;
  const refused = d && d.path === null ? `the project folder ${d.candidate} is not used as a default (${d.reason}): open the client in a project folder, or ` : '';
  return `${refused}run \`${command} set read_roots --add ${dir ? shellWord(dir, platform) : '<dir>'}\` and restart the server (over stdio: restart the client)`;
}

// What the agent is told with a path outside the read roots: the boundary is the user's.
export const ROOTS_BOUNDARY = 'Ask the user to add the folder; do not copy the file elsewhere to get around this.';

// The read roots in force, for refusals: "none" or the list.
export function rootsInForce(roots) {
  return roots.length ? roots.join(', ') : 'none';
}

// The daily budget refusal: where the value comes from and how to change it.
export function budgetAction(loaded = {}) {
  const src = loaded.sources?.daily_budget_usd;
  let where = '';
  if (src === 'file') where = `daily_budget_usd is set in ${loaded.file}; `;
  else if (src === 'default') where = 'daily_budget_usd is the default; ';
  else if (typeof src === 'string') where = `daily_budget_usd comes from ${src}; `;
  return `${where}to change it: ${settingAction('daily_budget_usd', loaded, '<usd>')}`;
}

export function noKeyText(env = process.env) {
  const ui = settingsUi(env);
  if (ui === CONTAINER_UI) return `OpenRouter key is not set: ${CONTAINER_ENV('CHEAP_EYES_OPENROUTER_KEY', '<key>')}; with compose, the .env file next to compose.yaml is the place`;
  if (ui) return `OpenRouter key is not set (env CHEAP_EYES_OPENROUTER_KEY): set the OpenRouter key in ${ui} and restart the server`;
  return 'OpenRouter key is not set: set the environment variable CHEAP_EYES_OPENROUTER_KEY where the server is started, or run `cheap-eyes init`, then restart the server';
}

export const REGION_TEXT = 'OpenRouter refuses requests from this network (some regions are blocked). A proxy is needed';

// The command that sets the https_proxy setting of this install.
export function setProxyCommand(value = 'http://host:port', command = cliCommand()) {
  return `${command} set ${PROXY_SETTING} ${value}`;
}

const RESTART_LOCAL = 'restart the server (over stdio: restart the client, such as Claude Code, Codex or Claude Desktop)';

// HTTP 403 from OpenRouter that is a refused network (a public catalogue call, the
// sign-in's key exchange, or any answer without an OpenRouter error object): the region
// text and how to set a proxy here. With a settings UI the proxy is set there, whatever
// HTTPS_PROXY the process inherited from the launcher; a local install gets the
// https_proxy setting through its own launcher.
export function regionBlockedText(env = process.env, { command = undefined } = {}) {
  const ui = settingsUi(env);
  const state = proxyState(env);
  let action;
  if (ui === CONTAINER_UI) {
    action = state === 'HTTPS_PROXY set' ? `the proxy in HTTPS_PROXY is refused too: point HTTPS_PROXY of the container at a proxy in another region, ${RECREATE}` : `set HTTPS_PROXY=<proxy URL> and NODE_USE_ENV_PROXY=1 in the environment of the container, ${RECREATE}`;
  } else if (ui) {
    action = state === 'HTTPS_PROXY set' ? `the proxy in use is refused too: put a proxy in another region into ${proxySetting(ui)} and restart the server` : `fill ${proxySetting(ui)} (http://host:port) and restart the server`;
  } else if (state === 'HTTPS_PROXY set' && proxyFromSettings(env)) {
    action = `the proxy in the ${PROXY_SETTING} setting (${maskProxyUrl(env.https_proxy || env.HTTPS_PROXY)}) is refused too: put a proxy in another region there with \`${setProxyCommand(undefined, command ?? cliCommand())}\` and ${RESTART_LOCAL}`;
  } else if (state === 'HTTPS_PROXY set') {
    action = 'the proxy in HTTPS_PROXY is refused too: point it at a proxy in another region and restart the server';
  } else if (state !== 'direct') {
    action = `the proxy is not in use: ${state.replace(/^direct \(|\)$/g, '')}; fix that and restart the server`;
  } else {
    action = `set a proxy for this install with \`${setProxyCommand(undefined, command ?? cliCommand())}\` (a proxy in a region OpenRouter serves; http://<USER>:<PASS>@host:port when it needs a login), then ${RESTART_LOCAL}; or set HTTPS_PROXY=<proxy URL> and NODE_USE_ENV_PROXY=1 in the environment of the server and restart it`;
  }
  return `${REGION_TEXT}: ${action}`;
}

// A proxy of the launcher that could not be switched on (stdio setup state): why, and
// what to do. `why` never carries the proxy URL.
// `fromSettings`: the proxy came from the https_proxy setting, not from the launcher.
export function proxyFailText(why, env = process.env, { restarted = false, nodeVersion = process.versions.node, fromSettings = false } = {}) {
  const ui = settingsUi(env);
  const what = fromSettings ? `the ${PROXY_SETTING} setting` : PROXY_ENV;
  const empty = fromSettings ? `remove it (\`${setProxyCommand('""')}\`)` : `empty ${ui && ui !== CONTAINER_UI ? proxySetting(ui) : `the environment variable ${PROXY_ENV}`}`;
  const how = restarted ? ` Node ${nodeVersion} has no http.setGlobalProxyFromEnv (Node 24.14 or newer has it), so the server started itself again with the proxy, and that failed.` : '';
  const fix = restarted ? `run cheap-eyes on Node 24.14 or newer, or ${empty} to connect directly` : `${empty} to connect directly`;
  return `the proxy in ${what} could not be switched on: ${why}.${how}\nto fix: ${fix}, and restart the server`;
}

// A settings file or variable that cannot be used (stdio setup state, check-config,
// serve): what to fix. `e`: a ConfigError.
export function configErrorAction(e, ui = null) {
  if (e.kind === 'config-missing') return 'create that file or unset CHEAP_EYES_CONFIG, then restart the server';
  if (ui === CONTAINER_UI) {
    if (e.envVar) return `fix the environment variable ${e.envVar} of the container, ${RECREATE}`;
    return `fix the settings file ${e.file ?? '(CHEAP_EYES_CONFIG)'} mounted into the container, ${RECREATE}`;
  }
  if (e.envVar) {
    return ui ? `fix the value in ${ui} (environment variable ${e.envVar}) and restart the server` : `fix the environment variable ${e.envVar} where the server is started, and restart it`;
  }
  if (ui) return `fix the settings in ${ui} and restart the server`;
  if (e.kind === 'json') return `fix the JSON in ${e.file}, then restart the server`;
  if (e.kind === 'unreadable') return `make ${e.file} readable, then restart the server`;
  return `fix the fields named above in ${e.file}, or run \`cheap-eyes set <key> <value>\` (no value removes the key), then restart the server; \`cheap-eyes check-config\` lists every problem`;
}
