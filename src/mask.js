// Secret masking. Always on; applied to file content and to `task` before anything
// leaves the machine. Works per line so line numbers never shift; multi-line secrets
// (PEM blocks, YAML block scalars under a secret key) are found on the whole text first.
// Existing masks (`[token]`, `<SECRET>` …) stay.
//
// Every built-in rule is linear in the line length: each has a literal anchor, a
// bounded quantifier or a lookbehind that allows one start per run of characters.
// A 2 MB single-line file must not stall the event loop (see test/mask-perf.test.js).

const MASK_WORD = String.raw`(?:\[[a-z_]+\]|<[A-Z][A-Z_]*>)`;
const IS_MASK = new RegExp(`^${MASK_WORD}$`);
// URL userinfo that holds no secret: placeholders (`<USER>:<PASS>`) or a login already
// shown as asterisks (`***:***`, as cheap-eyes prints a proxy).
const IS_MASKED_INFO = new RegExp(`^(?:${MASK_WORD}|\\*+)(?::(?:${MASK_WORD}|\\*+))?$`);
const PLACEHOLDER = /^(?:|null|!secret(?:\s.*)?|\*+|\$\{[a-z_][a-z0-9_]*\}|\{\{[^{}"']*\}\})$/i;
const KV_SKIP_VALUE = /^(?:true|false|none|~|[|>][0-9+-]{0,2})$/i;
const KEY_CHARS = 'A-Za-z0-9_.-';
const MAX_KEY = 64;

// ---- secret key names, compared by segments ----

const SECRET_SEGMENTS = new Set(['password', 'passwd', 'pwd', 'secret', 'token']);
const ADDED_SECRET_SEGMENTS = new Set(['passphrase', 'psk', 'presharedkey']);
// A `key` segment is secret when the same key name also has one of these, anywhere.
const KEY_QUALIFIERS = new Set(['api', 'access', 'private', 'secret', 'client', 'auth']);
const SECRET_JOINED = new Set(['apikey', 'clientsecret', 'privatekey', 'accesskey']);
const PASSWORD_SUFFIX = /(?:password|passwd)$/;
const RUSSIAN_KEY = /(?:пароль|секрет|токен)(?:[ \t]+[\p{L}\p{N}_-]+){0,2}/u.source;
const RUSSIAN_SECRET = new RegExp(`^${RUSSIAN_KEY}$`, 'iu');
// Shell working directories, not passwords.
const NOT_SECRET_KEYS = new Set(['PWD', 'OLDPWD']);

// `accessToken` → access, token; `APIKey` → api, key; `db_password2` → db, password, 2.
export function keySegments(key) {
  return key
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Za-z])([0-9])/g, '$1 $2')
    .split(/[\s_.-]+/)
    .filter(Boolean)
    .map((s) => s.toLowerCase());
}

export function isSecretKey(key) {
  if (NOT_SECRET_KEYS.has(key)) return false;
  if (RUSSIAN_SECRET.test(key)) return true;
  const segs = keySegments(key);
  if (segs.some((s) => SECRET_SEGMENTS.has(s) || SECRET_JOINED.has(s))) return true;
  if (segs.includes('key') && segs.some((s) => KEY_QUALIFIERS.has(s))) return true;
  return !/_(?:file|path)$/i.test(key) &&
    (segs.some((s) => ADDED_SECRET_SEGMENTS.has(s) || PASSWORD_SUFFIX.test(s)) ||
      /(?:^| )(?:pass phrase|pre ?shared key)(?: |$)/.test(segs.join(' ')));
}

function isCompoundPassKey(key) {
  if (!/pass$/i.test(key)) return false;
  const segs = keySegments(key);
  return segs.length >= 2 && segs.at(-1) === 'pass';
}

const COUNTER_SEGMENTS = new Set(('count counts counter budget limit quota usage used left remaining total sum max min avg mean size length len window ratio rate price cost delta ttl expires expiry timeout lifetime input output prompt completion').split(' '));
const KEY_HEAD = String.raw`(?<![${KEY_CHARS}])(["']?)([${KEY_CHARS}]{1,${MAX_KEY}})\1([ \t]*[:=][ \t]*)`;
const KV_HEAD = new RegExp(KEY_HEAD, 'g');
const RUSSIAN_HEAD = new RegExp(String.raw`(?<![\p{L}\p{N}_.-])(["']?)(${RUSSIAN_KEY})\1([ \t]*[:=][ \t]*)`, 'giu');
const BRACED_VALUE = String.raw`(?:\$\{[^{}\r\n]*\}|\{\{[^{}\r\n]*\}\})`;
const BARE_TAIL = String.raw`(?:[^\s,;{}$]+|${BRACED_VALUE}|\$)*`;
const NEXT_FIELD = String.raw`(?!(?:["']?[${KEY_CHARS}]{1,${MAX_KEY}}["']?|(?:\*\*?|__?|\x60)[${KEY_CHARS}]{1,${MAX_KEY}}(?:\*\*?|__?|\x60))[ \t]*[:=])`;
function valueForms(boundary = '') {
  return String.raw`(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|((?:${BRACED_VALUE}|[^\s"',;{}#])${BARE_TAIL}(?:[ \t]+${boundary}(?:${BRACED_VALUE}|[^\s,;{}#])${BARE_TAIL})*))`;
}
const KV_VALUE = new RegExp(valueForms(), 'y');
const KV_QUOTED = /"((?:[^"\\]|\\.)*)"|'([^']*)'/y;
const FIELD_VALUE = new RegExp(valueForms(NEXT_FIELD), 'y');
const NUMBER = String.raw`[+-]?[0-9]+(?:_[0-9]+)*(?:\.[0-9]+(?:_[0-9]+)*)?(?:[eE][+-]?[0-9]+(?:_[0-9]+)*)?`;
const COUNTER_NUMBER = new RegExp(String.raw`(?:"${NUMBER}"|'${NUMBER}'|${NUMBER}(?=$|[\s,;{}#]))`, 'y');
const PASS_NUMBER = String.raw`(?:${NUMBER}|[+-]?\.[0-9]+(?:_[0-9]+)*(?:[eE][+-]?[0-9]+)?)`;
const BASE_INTEGER = /[+-]?0(?:x[0-9a-f]+(?:_[0-9a-f]+)*|b[01]+(?:_[01]+)*|o[0-7]+(?:_[0-7]+)*)/i.source;
const DURATION_UNIT = /(?:nanoseconds?|microseconds?|milliseconds?|seconds?|minutes?|hours?|days?|ns|us|\u00b5s|ms|secs?|mins?|hrs?|[smhd])/u.source;
const DURATION_PART = String.raw`${PASS_NUMBER}[ \t]*${DURATION_UNIT}`;
const PASS_STATUS = new RegExp(String.raw`^(?:${PASS_NUMBER}(?:[ \t]*%)?|${BASE_INTEGER}|${DURATION_PART}(?:[ \t]*${DURATION_PART})*|\d+:\d{2}(?::\d{2})?(?:\.\d+)?|ok|yes|no|none|null|true|false|pass|passed|fail|failed|skip|skipped)$`, 'i');

function isCounterKey(key) {
  const segs = keySegments(key);
  return segs.includes('token') && segs.some((s) => COUNTER_SEGMENTS.has(s)) &&
    !isSecretKey(segs.filter((s) => s !== 'token').join('_'));
}

function isPlaceholder(value) {
  const text = value.trim();
  return PLACEHOLDER.test(text) || IS_MASK.test(text);
}

function skipKeyValue(value) {
  return KV_SKIP_VALUE.test(value.trim()) || isPlaceholder(value);
}

function isCounterValue(key, value) {
  COUNTER_NUMBER.lastIndex = 0;
  return isCounterKey(key) && COUNTER_NUMBER.test(value);
}

function isSecretField(key, value) {
  if (isSecretKey(key)) return !isCounterValue(key, value);
  return isCompoundPassKey(key) && !PASS_STATUS.test(value.trim());
}

function hasMarkdownColon(line, index, key, separator) {
  const end = index + key.length + separator.length;
  if ((line[end] !== '*' && line[end] !== '_' && line[end] !== '`') || !/[:=]$/.test(separator)) return false;
  const close = /^(?:\*\*?|__?|`)/.exec(line.slice(end, end + 2))?.[0];
  if (!close) return false;
  const open = close[0] === '_' && key.startsWith(close) ? index : index - close.length;
  return open >= 0 && line.startsWith(close, open) && !/[\p{L}\p{N}_*`]/u.test(line[open - 1] ?? '');
}

function maskKeyValues(line, re, counts, kinds = new Map()) {
  const parts = [];
  let copied = 0;
  let head;
  re.lastIndex = 0;
  while ((head = re.exec(line))) {
    const key = head[2];
    if (!head[1] && hasMarkdownColon(line, head.index, key, head[3])) continue;
    let kind = kinds.get(key);
    if (kind === undefined) {
      kind = isSecretKey(key) ? (isCounterKey(key) ? 2 : 1) : isCompoundPassKey(key) ? 3 : 0;
      kinds.set(key, kind);
    }
    const start = re.lastIndex;
    if (kind === 0) {
      KV_QUOTED.lastIndex = start;
      const quoted = KV_QUOTED.exec(line);
      if (quoted) {
        const end = KV_QUOTED.lastIndex;
        const inside = quoted[1] ?? quoted[2];
        if (/[:=]/.test(inside)) {
          const masked = maskKeyValues(inside, new RegExp(re.source, re.flags), counts, kinds);
          if (masked !== inside) {
            parts.push(line.slice(copied, start + 1), masked);
            copied = end - 1;
          }
        }
        re.lastIndex = end;
      }
      continue;
    }
    if (kind === 2) {
      COUNTER_NUMBER.lastIndex = start;
      if (COUNTER_NUMBER.test(line)) {
        re.lastIndex = COUNTER_NUMBER.lastIndex;
        continue;
      }
    }
    const reader = kind === 3 ? FIELD_VALUE : KV_VALUE;
    reader.lastIndex = start;
    const value = reader.exec(line);
    if (!value) continue;
    re.lastIndex = reader.lastIndex;
    const raw = value[1] ?? value[2] ?? value[3];
    if (skipKeyValue(raw) || (kind === 3 && PASS_STATUS.test(raw.trim()))) continue;
    const wrap = value[1] !== undefined ? '"' : value[2] !== undefined ? "'" : '';
    parts.push(line.slice(copied, start), wrap + '[token]' + wrap);
    copied = re.lastIndex;
    counts.kv_secret = (counts.kv_secret ?? 0) + 1;
  }
  if (!parts.length) return line;
  parts.push(line.slice(copied));
  return parts.join('');
}

function redactSpans(line, spans, counts, name) {
  if (!spans.length) return line;
  const parts = [];
  let copied = 0;
  for (const [start, end] of spans) {
    parts.push(line.slice(copied, start), '[token]');
    copied = end;
  }
  counts[name] = (counts[name] ?? 0) + spans.length;
  return parts.join('') + line.slice(copied);
}

const CODE_SPAN = /`([^`]*)`/y;
const INLINE_WRAP = /^(\*\*?|__?|`)([^\r\n]*)\1$/;
const TABLE_KEY = new RegExp(String.raw`^(?:[${KEY_CHARS}]{1,${MAX_KEY}}|${RUSSIAN_KEY})$`, 'iu');

function maskMarkdownFields(line, re, counts) {
  const spans = [];
  re.lastIndex = 0;
  let head;
  while ((head = re.exec(line))) {
    const [, mark, key] = head;
    if (!isSecretKey(key) && !isCompoundPassKey(key)) continue;
    const start = re.lastIndex;
    const inside = line.slice(head.index, start).trimEnd().endsWith(mark);
    const reader = inside && isSecretKey(key) ? KV_VALUE : FIELD_VALUE;
    CODE_SPAN.lastIndex = reader.lastIndex = start;
    const code = CODE_SPAN.exec(line);
    const value = code ?? reader.exec(line);
    if (!value) continue;
    const raw = value[1] ?? value[2] ?? value[3];
    const wrap = code || value[1] !== undefined || value[2] !== undefined ? 1 : 0;
    re.lastIndex = code ? CODE_SPAN.lastIndex : reader.lastIndex;
    if (!skipKeyValue(raw) && isSecretField(key, raw)) spans.push([start + wrap, re.lastIndex - wrap]);
  }
  return redactSpans(line, spans, counts, 'kv_secret');
}

function maskTableCells(line, re, counts) {
  const spans = [];
  let start = 0;
  let key = '';
  let pipes = 0;
  function cell(end) {
    const raw = line.slice(start, end);
    let value = raw.trim();
    let from = start + raw.length - raw.trimStart().length;
    const wrapped = INLINE_WRAP.exec(value);
    const codeKey = wrapped?.[1] === '`';
    if (wrapped) {
      from += wrapped[1].length;
      value = wrapped[2];
    }
    if (key && !skipKeyValue(value) && isSecretField(key, value)) spans.push([from, from + value.length]);
    key = !codeKey && TABLE_KEY.test(value) ? value : '';
  }
  re.lastIndex = 0;
  let pipe;
  while ((pipe = re.exec(line))) {
    cell(re.lastIndex - 1);
    start = re.lastIndex;
    pipes++;
  }
  if (pipes < 2) return line;
  cell(line.length);
  return redactSpans(line, spans, counts, 'kv_secret');
}

function shellExpansionEnds(line) {
  const starts = [];
  const ends = new Map();
  for (const match of line.matchAll(/[{}]/g)) {
    if (match[0] === '{') {
      starts.push(match.index);
    } else {
      const start = starts.pop();
      if (start !== undefined && line[start - 1] === '$') ends.set(start - 1, match.index + 1);
    }
  }
  return ends;
}

function maskNestedDefaults(line, re, counts) {
  const spans = [];
  let ends;
  let match;
  re.lastIndex = 0;
  while ((match = re.exec(line))) {
    if (!isSecretKey(match[2])) continue;
    const start = re.lastIndex;
    ends ??= shellExpansionEnds(line);
    let end = ends.get(start);
    if (!end || !line.slice(start + 2, end).includes('{')) continue;
    while (end < line.length && !/[\s"',;{}]/.test(line[end])) end = ends.get(end) ?? end + 1;
    spans.push([start, end]);
    re.lastIndex = end;
  }
  return redactSpans(line, spans, counts, 'kv_secret');
}

function backslashesBefore(line, index) {
  let start = index;
  while (line[start - 1] === '\\') start--;
  return index - start;
}

function cookieValueEnd(line, start, quoteIndex) {
  const quote = line[quoteIndex];
  if (quote !== '"' && quote !== "'") return line.length;
  const width = backslashesBefore(line, quoteIndex);
  for (let end = line.indexOf(quote, start); end !== -1; end = line.indexOf(quote, end + 1)) {
    const slashes = backslashesBefore(line, end);
    if (width > 0 ? slashes === width : quote === "'" || slashes % 2 === 0) return end - width;
  }
  return line.length;
}

function skipHorizontal(line, start) {
  while (line[start] === ' ' || line[start] === '\t') start++;
  return start;
}

const COOKIE_PAIR = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+=/;
const ARRAY_SCALAR = /(?:null|true|false|-?[0-9]+(?:\.[0-9]+)?)(?=[ \t,\]])/y;

function maskCookieProperties(line, re, counts) {
  const spans = [];
  re.lastIndex = 0;
  let head;
  while ((head = re.exec(line))) {
    const width = head[1].length;
    let start = re.lastIndex;
    const array = line[start] === '[';
    if (array) start = skipHorizontal(line, start + 1);
    do {
      const quoteAt = start + width;
      const quote = line[quoteAt];
      if ((quote === '"' || quote === "'") && line.startsWith(head[1], start)) {
        const from = quoteAt + 1;
        const end = cookieValueEnd(line, from, quoteAt);
        if (end === line.length) break;
        if (COOKIE_PAIR.test(line.slice(from, end).trimStart())) spans.push([from, end]);
        start = end + width + 1;
      } else {
        ARRAY_SCALAR.lastIndex = start;
        if (!array || !ARRAY_SCALAR.test(line)) break;
        start = ARRAY_SCALAR.lastIndex;
      }
      re.lastIndex = start;
      if (!array) break;
      start = skipHorizontal(line, start);
      if (line[start] !== ',') break;
      start = skipHorizontal(line, start + 1);
    } while (start < line.length);
  }
  return redactSpans(line, spans, counts, 'cookie');
}

function maskCookies(line, re, counts) {
  const spans = [];
  let match;
  re.lastIndex = 0;
  while ((match = re.exec(line))) {
    const start = re.lastIndex;
    let end = cookieValueEnd(line, start, match.index - 1);
    while (end > start && /[ \t\r]/.test(line[end - 1])) end--;
    spans.push([start, end]);
    re.lastIndex = end;
  }
  return redactSpans(line, spans, counts, 'cookie');
}

const ESCAPED_QUOTE = /(?<!\\)(\\+)"/g;
const ESCAPED_BARE = /[^\s,}\]]+/y;

function maskEscapedJson(line, re, counts) {
  const spans = [];
  let match;
  re.lastIndex = 0;
  while ((match = re.exec(line))) {
    const [, slashes, key] = match;
    if (!isSecretKey(key) && !isCompoundPassKey(key)) continue;
    const opening = slashes + '"';
    let start = re.lastIndex;
    let end;
    if (line.startsWith(opening, start)) {
      start += opening.length;
      ESCAPED_QUOTE.lastIndex = start;
      let closing;
      do { closing = ESCAPED_QUOTE.exec(line); } while (closing && closing[1] !== slashes);
      if (!closing) continue;
      end = closing.index;
      re.lastIndex = ESCAPED_QUOTE.lastIndex;
    } else {
      ESCAPED_BARE.lastIndex = start;
      if (!ESCAPED_BARE.test(line)) continue;
      end = ESCAPED_BARE.lastIndex;
      re.lastIndex = end;
    }
    const value = line.slice(start, end);
    if (!skipKeyValue(value) && isSecretField(key, value)) spans.push([start, end]);
  }
  return redactSpans(line, spans, counts, 'kv_secret');
}

const XML_ATTR = /(?:^|[ \t])([\w:.-]+)[ \t]*=[ \t]*("|'|&quot;|&apos;)((?:(?!\2).)*)\2/g;

function maskMarkup(line, re, counts) {
  const spans = [];
  let opening;
  let match;
  re.lastIndex = 0;
  while ((match = re.exec(line))) {
    const [tag, closing, name, attributes] = match;
    const localName = name.slice(name.lastIndexOf(':') + 1);
    if (closing && opening?.name === name) {
      const body = line.slice(opening.end, match.index);
      if (!body.includes('<') && !isPlaceholder(body) &&
          opening.keys.some((key) => isSecretField(key, body.trim()))) {
        spans.push([opening.end + body.length - body.trimStart().length, opening.end + body.trimEnd().length]);
      }
    }
    opening = null;
    if (closing) continue;
    XML_ATTR.lastIndex = 0;
    const keys = [];
    let attribute;
    let fieldValue;
    let valueSpan;
    const escaped = tag.startsWith('&lt;');
    while ((attribute = XML_ATTR.exec(attributes))) {
      const [, attr, quote, value] = attribute;
      const key = attr.toLowerCase();
      if ((key === 'name' || key === 'key') && (isSecretKey(value) || isCompoundPassKey(value))) keys.push(value);
      if (key === 'value') {
        const end = match.index + (escaped ? 4 : 1) + name.length + XML_ATTR.lastIndex - quote.length;
        fieldValue = value;
        valueSpan = [end - value.length, end];
      }
    }
    if (valueSpan && !isPlaceholder(fieldValue) &&
        keys.some((key) => isSecretKey(key) || !PASS_STATUS.test(fieldValue.trim()))) spans.push(valueSpan);
    if (isSecretKey(localName) || isCompoundPassKey(localName)) keys.push(localName);
    if (keys.length && !tag.endsWith(escaped ? '/&gt;' : '/>')) opening = { name, keys, end: re.lastIndex };
  }
  return redactSpans(line, spans, counts, 'kv_secret');
}

const PASSWORD_COMMAND = /(?:curl|mysql|mysqldump|mariadb|sshpass|docker|podman|redis-cli)(?:\.exe)?/.source;
const SHELL_ARG = new RegExp(
  String.raw`(?:"(?:[^"\\]|\\.)*"|'[^']*'|\\.|[^\s"'\\,;&|<>\x60]+|,(?![\s<>]|$|${PASSWORD_COMMAND}[ \t]|(?:["']?[\w.-]{1,64}["']?|(?:\*\*?|__?|\x60)[\w.-]{1,64}(?:\*\*?|__?|\x60)?)[ \t]*[:=]))+`,
  'y',
);
const CLI_VARIABLE = /^\$[A-Z_][A-Z_0-9]*$/;
const CLI_OPTION = /^-[a-z-]/i;
const MYSQL_COMMANDS = new Set(['mysql', 'mysqldump', 'mariadb']);
const CURL_SWITCHES = /^(?:[aBfGgIiJjklLMnNO]|[pqRsSvVZ046123#:])$/;
const CONTAINER_VALUE_OPTIONS = new Set([
  '--config', '--connection', '--context', '--host', '--log-level',
  '--ssh', '--tlscacert', '--tlscert', '--tlskey', '--url', '-c', '-H',
]);
const CONTAINER_SWITCHES = new Set(['--debug', '--help', '--remote', '--tls', '--tlsverify', '-D', '-h']);

function containerSubcommand(line, from) {
  let end = from;
  for (;;) {
    const start = skipHorizontal(line, end);
    SHELL_ARG.lastIndex = start;
    const word = SHELL_ARG.exec(line)?.[0];
    if (!word) return { end, login: false };
    if (word === 'login') return { end: SHELL_ARG.lastIndex, login: true };
    const equals = word.indexOf('=');
    if (CONTAINER_SWITCHES.has(word) || (equals > 0 && CONTAINER_VALUE_OPTIONS.has(word.slice(0, equals)))) {
      end = SHELL_ARG.lastIndex;
      continue;
    }
    if (!CONTAINER_VALUE_OPTIONS.has(word)) return { end, login: false };
    SHELL_ARG.lastIndex = skipHorizontal(line, SHELL_ARG.lastIndex);
    if (!SHELL_ARG.test(line)) return { end, login: false };
    end = SHELL_ARG.lastIndex;
  }
}

function curlShortUser(line, from) {
  let i = from;
  while (CURL_SWITCHES.test(line[i] ?? '')) i++;
  return line[i] === 'u' ? i + 1 : -1;
}

function maskCommandLine(line, re, counts) {
  const spans = [];
  let command;
  let match;
  re.lastIndex = 0;
  while ((match = re.exec(line))) {
    const [, executable, longFlag, shortFlag] = match;
    const program = executable?.replace(/\.exe$/, '');
    if (program || !(longFlag || shortFlag)) {
      command = program;
      if (program === 'docker' || program === 'podman') {
        const subcommand = containerSubcommand(line, re.lastIndex);
        re.lastIndex = subcommand.end;
        if (subcommand.login) command = 'container-login';
      }
      continue;
    }
    const curlEnd = command === 'curl' && shortFlag ? curlShortUser(line, match.index + 1) : -1;
    const curlUser = curlEnd >= 0 || (command === 'curl' && longFlag === 'user');
    const mysqlPassword = shortFlag === 'p' && MYSQL_COMMANDS.has(command);
    const sshPassword = shortFlag === 'p' && command === 'sshpass';
    const containerPassword = shortFlag === 'p' && command === 'container-login';
    const redisPassword = shortFlag === 'a' && command === 'redis-cli';
    if (!curlUser && !mysqlPassword && !sshPassword && !containerPassword && !redisPassword) {
      if (!longFlag || !isSecretKey(longFlag) || /(?:^|[_.-])(?:file|path)$/i.test(longFlag)) continue;
    }
    let start = curlEnd >= 0 ? curlEnd : re.lastIndex;
    let attached = false;
    if (curlUser && longFlag && line[start] === '=') {
      start++;
      attached = true;
    } else if (!mysqlPassword) {
      const afterSpace = skipHorizontal(line, start);
      if (afterSpace === start && curlEnd < 0 && !sshPassword && !containerPassword) continue;
      attached = afterSpace === start;
      start = afterSpace;
    }
    KV_QUOTED.lastIndex = start;
    const quoted = KV_QUOTED.test(line) && /^(?:$|[\s,;&|<>])/.test(line.slice(KV_QUOTED.lastIndex, KV_QUOTED.lastIndex + 1));
    SHELL_ARG.lastIndex = start;
    const arg = quoted ? line.slice(start, KV_QUOTED.lastIndex) : SHELL_ARG.exec(line)?.[0];
    if (!arg || (!attached && !mysqlPassword && !sshPassword && CLI_OPTION.test(arg))) continue;
    let end = quoted ? KV_QUOTED.lastIndex : SHELL_ARG.lastIndex;
    re.lastIndex = end;
    if (sshPassword) command = undefined;
    if (quoted) {
      start++;
      end--;
    }
    if (curlUser) {
      const colon = line.slice(start, end).indexOf(':');
      if (colon < 0) continue;
      start += colon + 1;
      KV_QUOTED.lastIndex = start;
      if (KV_QUOTED.test(line) && KV_QUOTED.lastIndex === end) {
        start++;
        end--;
      }
    }
    const value = line.slice(start, end);
    if (longFlag && isCounterValue(longFlag, value)) continue;
    if (!isPlaceholder(value) && !CLI_VARIABLE.test(value)) spans.push([start, end]);
  }
  return redactSpans(line, spans, counts, 'cli_secret');
}

// ---- single-line rules ----

const PROVIDER_TOKEN = new RegExp(
  String.raw`(?<![A-Za-z0-9_])(?:` + [
    /(?:glpat|gloas|gldt|glrt|glrtr|glcbt|gljsrt|glptt|glft|glimt|glagent|glwt|glsoat|glffct|glhcat)-[A-Za-z0-9_-]{16,}/,
    /pypi-[A-Za-z0-9_-]{32,}={0,2}/,
    /npm_[A-Za-z0-9]{36,}/,
    /hf_[A-Za-z0-9]{30,}/,
    /dckr_(?:pat|oat)_[A-Za-z0-9_-]{20,}/,
    /do[por]_v1_[a-f0-9]{64}/,
    /(?:(?:sk|rk)_(?:live|test)_|whsec_)[A-Za-z0-9_-]{16,}/,
    /xapp-[0-9]-[A-Z0-9]+-[0-9]+-[A-Za-z0-9_-]{16,}/,
    /xoxc-[A-Za-z0-9-]{10,}/,
    /xoxd-(?:[A-Za-z0-9_+\/=-]|%[A-Fa-f0-9]{2}){16,}/,
    /AIza[A-Za-z0-9_-]{35,}/,
    /SG\.[A-Za-z0-9_-]{22,}\.[A-Za-z0-9_-]{43,}/,
    /t1\.[A-Za-z0-9_-]{200,}={0,2}\.[A-Za-z0-9_-]{86}={0,2}/,
    /sntrys_[A-Za-z0-9+/]{20,}={0,2}_[A-Za-z0-9+/]{43}(?![+/])/,
    /sntryu_[a-f0-9]{64}/,
    /hv[bs]\.[A-Za-z0-9_-]{16,}(?:\.[A-Za-z0-9_-]+)?/,
    /glsa_[A-Za-z0-9]{32}_[A-Fa-f0-9]{8}/,
    /tskey-(?:auth|api|client|webhook|scim)-[A-Za-z0-9]{6,}-[A-Za-z0-9]{12,}/,
    /AGE-SECRET-KEY-1[AC-HJ-NP-Z02-9]{58}/,
    /ATATT3[A-Za-z0-9_-]{30,}={0,2}/,
    /ntn_[A-Za-z0-9]{42,}/,
    /figd_[A-Za-z0-9_-]{40,}/,
    /PMAK-[A-Fa-f0-9]{24}-[A-Fa-f0-9]{34}/,
    /shpat_[A-Fa-f0-9]{32}/,
    /dapi[A-Fa-f0-9]{32}(?:-[0-9])?/,
    /pul-[A-Fa-f0-9]{40}/,
    /[A-Za-z0-9]{14}\.atlasv1\.[A-Za-z0-9_=-]{60,70}/,
    /ops_[A-Za-z0-9+/]{40,}={0,2}(?![+/])/,
    /gsk_[A-Za-z0-9]{44,}/,
    /xai-[A-Za-z0-9]{76,}/,
  ].map((pattern) => pattern.source).join('|') + String.raw`)(?![A-Za-z0-9_])`,
  'g',
);

const PASSWORD_HASH = new RegExp(
  String.raw`(?<![\w$])(?:` + [
    /\$2[aby]\$(?:0[4-9]|[12][0-9]|3[01])\$[./A-Za-z0-9]{53}/,
    /\$(?:1|apr1)\$[./A-Za-z0-9]{0,8}\$[./A-Za-z0-9]{22}/,
    /\$5\$(?:rounds=[0-9]+\$)?[./A-Za-z0-9]{0,16}\$[./A-Za-z0-9]{43}/,
    /\$6\$(?:rounds=[0-9]+\$)?[./A-Za-z0-9]{0,16}\$[./A-Za-z0-9]{86}/,
    /\$y\$[./A-Za-z0-9]+\$[./A-Za-z0-9]{0,86}\$[./A-Za-z0-9]{43}/,
    /\$argon2(?:id|i|d)\$(?:v=[0-9]+\$)?m=[0-9]+,t=[0-9]+,p=[0-9]+\$[A-Za-z0-9+/]{11,}\$[A-Za-z0-9+/]{6,}/,
  ].map((pattern) => pattern.source).join('|') + String.raw`)(?![/\w]|\.(?=[./\w]))`,
  'g',
);

// [name, regex, replacer, wholeLine]. Specific token shapes precede generic shapes.
const RULES = [
  ['cookie', /(?<!\\)(\\{0,3})(["'])(?:Set-)?Cookie\1\2[ \t]*:[ \t]*/gi, maskCookieProperties, true],
  ['cookie', /(?<![\w-])(?:Set-)?Cookie:[ \t]*(?=[!#$%&'*+.^_`|~0-9A-Za-z-]+=)/gi, maskCookies, true],
  ['cookie', /(?<![\w-])(_gitlab_session=)[A-Za-z0-9_-][A-Za-z0-9._+%=/-]*/g, (m, head) => `${head}[token]`],
  ['url_query', /((?:&amp;|[?&])(?:X-Amz-Signature|X-Goog-Signature|sig|signature)=)([^?&#\s\\"'<>),;]+)/gi, (m, head, v) => isPlaceholder(v) ? m : `${head}[token]`],
  ['webhook', /(\bhttps:\/\/hooks\.slack\.com\/services\/)(?:[A-Za-z0-9]{6,}\/){2}[A-Za-z0-9_-]{16,}/gi, (m, head) => `${head}[token]`],
  ['webhook', /(\bhttps:\/\/(?:discord\.com|discordapp\.com)\/api\/(?:v[0-9]+\/)?webhooks\/)\d{17,20}\/[A-Za-z0-9_-]{20,}/gi, (m, head) => `${head}[token]`],
  ['kv_secret', /(?<![\\])(\\{1,3})"([A-Za-z0-9_.-]{1,64})\1"[ \t]*:[ \t]*/g, maskEscapedJson, true],
  ['cli_secret', new RegExp(String.raw`(?<![\w.-])(?:(${PASSWORD_COMMAND})(?=[ \t]|$)|--([A-Za-z0-9_.-]{1,64})(?=[ \t=])|-([A-Za-z0-9#:]))|[;&|]`, 'g'), maskCommandLine, true],
  ['kv_secret', /(?<!\\)(?:\\\\)*\|/g, maskTableCells, true],
  ['kv_secret', new RegExp(String.raw`(?<![\p{L}\p{N}_*\x60])(\*\*?|__?|\x60)([${KEY_CHARS}]{1,${MAX_KEY}}|${RUSSIAN_KEY})(?:\1[ \t]*[:=]|[ \t]*[:=]\1)[ \t]*`, 'giu'), maskMarkdownFields, true],
  ['kv_secret', /<(\/?)([A-Za-z_][\w.:-]*)(?=[ \t/>])((?:[^<>"']|"[^"<]*"|'[^'<]*')*)>/g, maskMarkup, true],
  ['kv_secret', /&lt;(\/?)([A-Za-z_][\w.:-]*)(?=[ \t/]|&gt;)((?:(?!&(?:lt|gt);)[^<])*)&gt;/g, maskMarkup, true],
  ['kv_secret', new RegExp(KEY_HEAD + String.raw`(?=\$\{[A-Za-z_][A-Za-z_0-9]*:?[+=-])`, 'g'), maskNestedDefaults, true],
  ['kv_secret', RUSSIAN_HEAD, maskKeyValues, true],
  ['kv_secret', /((?<![\w.-])AccountKey=)([A-Za-z0-9+/]+={0,2})(?=$|[;\s"'])/gi, (m, head, v) => isPlaceholder(v) ? m : `${head}[token]`],
  [
    'auth_header',
    /(["']?Authorization["']?[ \t]*[:=][ \t]*["']?)([^"'\r\n]+)/gi,
    (m, head, value) => (IS_MASK.test(value.trim()) ? m : `${head}[token]`),
  ],
  ['bearer', /\b(Bearer[ \t]+)([A-Za-z0-9._~+/=-]{8,})/g, (m, head) => `${head}[token]`],
  ['url_userinfo', /\b(ss:\/\/)([A-Za-z0-9+/=_-]+)@/gi, (m, scheme, info) => (IS_MASK.test(info) ? m : `${scheme}[token]@`)],
  // Scheme length is bounded: an unbounded scheme is quadratic on `a.a.a.…`.
  [
    'url_userinfo',
    /(?<![a-z0-9+.-])([a-z][a-z0-9+.-]{0,31}:\/\/)([^\s/@?#[\]]+)@/gi,
    (m, scheme, info) => (IS_MASKED_INFO.test(info) ? m : `${scheme}[token]@`),
  ],
  ['url_query', /([?&]pbk=)([^&#\s"']+)/gi, (m, head, v) => (IS_MASK.test(v) ? m : `${head}[key]`)],
  ['url_query', /([?&]sid=)([^&#\s"']+)/gi, (m, head, v) => (IS_MASK.test(v) ? m : `${head}[id]`)],
  ['provider_token', PROVIDER_TOKEN, () => '[token]'],
  ['password_hash', PASSWORD_HASH, () => '[token]'],
  ['jwt', /\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/g, () => '[token]'],
  ['sk_key', /\bsk-[A-Za-z0-9_-]{16,}/g, () => '[key]'],
  ['github_token', /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g, () => '[token]'],
  ['aws_key_id', /(?<![A-Za-z0-9])(?:AKIA|ASIA)[A-Z0-9]{16}(?![A-Za-z0-9])/g, () => '[token]'],
  ['slack_token', /(?<![A-Za-z0-9])xox[abprs]-[A-Za-z0-9-]{10,}/g, () => '[token]'],
  ['telegram_bot_token', /(?<![A-Za-z0-9_-])\d{8,10}:[A-Za-z0-9_-]{35}(?![A-Za-z0-9_-])/g, () => '[token]'],
  [
    'kv_secret',
    new RegExp(KEY_HEAD + valueForms(), 'g'),
    (m, q, key, sep, dq, sq, bare, start, line) => {
      if (!isSecretKey(key)) return m;
      if (!q && hasMarkdownColon(line, start, key, sep)) return m;
      const value = dq ?? sq ?? bare ?? '';
      if (isCounterKey(key)) {
        COUNTER_NUMBER.lastIndex = 0;
        if (COUNTER_NUMBER.test(value)) return m;
      }
      if (skipKeyValue(value)) return m;
      const wrap = dq !== undefined ? '"' : sq !== undefined ? "'" : '';
      return `${q}${key}${q}${sep}${wrap}[token]${wrap}`;
    },
  ],
  ['kv_secret', KV_HEAD, maskKeyValues, true],
  ['uuid', /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, () => '[uuid]'],
  // 43-char base64/base64url (WireGuard, Reality keys), optional `=`; needs upper,
  // lower and digit. A 43-char path without dots may be masked too: that is the
  // price of never letting a key through. `=` is not in the lookbehind: `Key=<key>`.
  [
    'base64_43',
    /(?<![A-Za-z0-9+/_-])(?=[A-Za-z0-9+/_-]{0,42}[0-9])(?=[A-Za-z0-9+/_-]{0,42}[a-z])(?=[A-Za-z0-9+/_-]{0,42}[A-Z])[A-Za-z0-9+/_-]{43}=?(?![A-Za-z0-9+/_=-])/g,
    () => '[key]',
  ],
  // Exactly 32 hex, bounded: 40-char SHAs and short hashes survive.
  ['hex32', /(?<![A-Za-z0-9])[0-9a-fA-F]{32}(?![A-Za-z0-9])/g, () => '[id]'],
  // Mixed-case alphanumerics 28–40 long with a digit.
  [
    'mixed_alnum',
    /(?<![A-Za-z0-9])(?=[A-Za-z0-9]{0,39}[0-9])(?=[A-Za-z0-9]{0,39}[a-z])(?=[A-Za-z0-9]{0,39}[A-Z])[A-Za-z0-9]{28,40}(?![A-Za-z0-9])/g,
    () => '[token]',
  ],
];


// ---- multi-line secrets ----

const PEM_BEGIN = /-----BEGIN [A-Z0-9 ]{1,64}-----/;
const PEM_END = /-----END [A-Z0-9 ]{1,64}-----/;
// `password: |`, `- api_key: >-`, `"token": |2` …
const YAML_BLOCK_KEY = new RegExp(
  String.raw`^([ \t]*(?:-[ \t]+)?)(["']?)([${KEY_CHARS}]{1,${MAX_KEY}})\2[ \t]*:[ \t]*[|>][0-9+-]{0,2}[ \t]*(?:#.*)?$`,
);

function indentOf(line) {
  return /^[ \t]*/.exec(line)[0].length;
}

// Line index (0-based) → { kind: 'pem' | 'yaml', block }. For PEM the BEGIN/END lines
// stay; for YAML the key line stays and the indented body below it is masked.
export function multilineSecrets(lines) {
  const map = new Map();
  let block = 0;
  for (let i = 0; i < lines.length; i++) {
    if (PEM_BEGIN.test(lines[i])) {
      block++;
      let j = i + 1;
      for (; j < lines.length && !PEM_END.test(lines[j]); j++) map.set(j, { kind: 'pem', block });
      i = j;
      continue;
    }
    const y = YAML_BLOCK_KEY.exec(lines[i]);
    if (y && (isSecretKey(y[3]) || isCompoundPassKey(y[3]))) {
      block++;
      const keyIndent = y[1].length;
      let j = i + 1;
      for (; j < lines.length; j++) {
        if (lines[j].trim() === '') continue;
        if (indentOf(lines[j]) <= keyIndent) break;
        map.set(j, { kind: 'yaml', block });
      }
      i = j - 1;
    }
  }
  return map;
}

/**
 * multilineSecrets one line at a time, in file order: next(line) returns what the map
 * holds for that line ({ kind, block } or null). Fed every line of a file, it gives the
 * same result as multilineSecrets on the whole file.
 */
export class MultilineTracker {
  constructor() {
    this.block = 0;
    this.state = null; // null | { kind: 'pem' } | { kind: 'yaml', keyIndent }
  }

  next(line) {
    const s = this.state;
    if (s?.kind === 'pem') {
      if (PEM_END.test(line)) {
        this.state = null;
        return null;
      }
      return { kind: 'pem', block: this.block };
    }
    if (s?.kind === 'yaml') {
      if (line.trim() === '') return null;
      if (indentOf(line) > s.keyIndent) return { kind: 'yaml', block: this.block };
      this.state = null;
    }
    if (PEM_BEGIN.test(line)) {
      this.block++;
      this.state = { kind: 'pem' };
      return null;
    }
    const y = YAML_BLOCK_KEY.exec(line);
    if (y && (isSecretKey(y[3]) || isCompoundPassKey(y[3]))) {
      this.block++;
      this.state = { kind: 'yaml', keyIndent: y[1].length };
    }
    return null;
  }
}

export function compileExtra(patterns = []) {
  return patterns.map((p, i) => [`extra_${i + 1}`, new RegExp(p, 'g'), () => '[token]']);
}

function unusedMask(line, name) {
  const mask = `[${name}]`;
  if (!line.includes(mask)) return mask;
  const existing = new Set(line.match(new RegExp(MASK_WORD, 'g')));
  let suffix = '_';
  while (existing.has(`[${name}${suffix}]`)) suffix += '_';
  return `[${name}${suffix}]`;
}

function finishTokenMasks(line, pending, counts) {
  for (const [name, mask] of pending) {
    line = line.replaceAll(mask, () => {
      counts[name] = (counts[name] ?? 0) + 1;
      return '[token]';
    });
  }
  pending.clear();
  return line;
}

function maskLine(line, rules, counts) {
  let out = line;
  const pending = new Map();
  for (const [name, re, fn, wholeLine] of rules) {
    if (pending.size && name.startsWith('extra_')) out = finishTokenMasks(out, pending, counts);
    if (wholeLine) {
      out = fn(out, re, counts);
      continue;
    }
    re.lastIndex = 0;
    const deferCount = name === 'provider_token' || name === 'password_hash';
    out = out.replace(re, (...args) => {
      const r = fn(...args);
      if (deferCount && r !== args[0]) {
        // Count only masks that survive the enclosing value rules.
        if (!pending.has(name)) pending.set(name, unusedMask(line, name));
        return pending.get(name);
      }
      if (r !== args[0]) counts[name] = (counts[name] ?? 0) + 1;
      return r;
    });
  }
  return finishTokenMasks(out, pending, counts);
}

export class Masker {
  constructor(extraPatterns = []) {
    this.rules = [...RULES, ...compileExtra(extraPatterns)];
    this.counts = {};
  }

  // `lines`: the whole file; `indices`: 0-based lines to mask (default all).
  // Returns Map index → { text, hits, block } without counting anything yet.
  maskEach(lines, indices) {
    const multi = multilineSecrets(lines);
    const want = indices ?? lines.keys();
    const out = new Map();
    for (const i of want) out.set(i, this.entry(lines[i], multi.get(i)));
    return out;
  }

  // One line as maskEach gives it; `hit`: its multilineSecrets / MultilineTracker value.
  entry(line, hit) {
    if (hit) {
      const indent = hit.kind === 'yaml' ? /^[ \t]*/.exec(line)[0] : '';
      const replacement = hit.kind === 'pem' ? '[key]' : `${indent}[token]`;
      const masked = !IS_MASK.test(line.trim());
      return { text: masked ? replacement : line, hits: null, block: masked ? `${hit.kind}:${hit.block}` : null };
    }
    const hits = {};
    return { text: maskLine(line, this.rules, hits), hits, block: null };
  }

  // Add the masks of these entries (from maskEach) to this.counts; a multi-line
  // block counts once however many of its lines are included.
  tally(entries) {
    const blocks = new Set();
    for (const e of entries) {
      if (e.block) blocks.add(e.block);
      else for (const [k, v] of Object.entries(e.hits)) this.counts[k] = (this.counts[k] ?? 0) + v;
    }
    for (const b of blocks) {
      const name = b.startsWith('pem:') ? 'pem' : 'kv_secret';
      this.counts[name] = (this.counts[name] ?? 0) + 1;
    }
  }

  // Map index → masked text, counted.
  maskLines(lines, indices) {
    const entries = this.maskEach(lines, indices);
    this.tally(entries.values());
    return new Map([...entries].map(([i, e]) => [i, e.text]));
  }

  maskText(text) {
    const lines = text.split('\n');
    const m = this.maskLines(lines);
    return lines.map((_, i) => m.get(i)).join('\n');
  }
}
