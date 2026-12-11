// `cheap-eyes serve --http`: Streamable HTTP through the SDK's createMcpHandler, which
// builds a fresh McpServer per request and serves both protocol eras: 2026-07-28
// natively and 2025 clients statelessly (legacy: 'stateless', the default). The async
// job registry lives at module level, so it outlives requests.
//
// On a localhost bind (127.0.0.1, localhost, ::1) the SDK's localhost Host/Origin
// guards stand in front of MCP against DNS rebinding; on any other address there are
// no Host/Origin checks and the token alone protects the server.
//
// Auth, in front of MCP:
// - secret path  /private_<token>/mcp  (works as a claude.ai custom connector), or
// - /mcp with    Authorization: Bearer <token>.
// A wrong path is a bare 404 without WWW-Authenticate, /.well-known/* is 404 (so
// clients treat the server as authless and never start OAuth), and 401 is returned
// only when an Authorization header was sent and is wrong. Neither the token nor the
// request path is ever logged.
//
// The body is read here, after auth and the guards, and handed to the SDK parsed: a
// body over the limit is drained within a budget and answered 413 with
// Connection: close, so the client receives the 413 instead of a reset.
//
// Every answer with status >= 400 except 404 is logged as one line: method, status,
// reason, JSON-RPC method, MCP-Protocol-Version header. Never the token, the path or
// the body.
import { createHash, timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import { localhostHostValidation, localhostOriginValidation, toNodeHandler } from '@modelcontextprotocol/node';
import { createMcpHandler, isJsonContentType } from '@modelcontextprotocol/server';
import { readBody, sendTooLarge } from './body.js';
import { createServer } from './server.js';

export const DEFAULT_HOST = '127.0.0.1';
// A larger request body is answered 413 before it is parsed (the SDK default is 4 MiB).
export const MAX_REQUEST_BODY_BYTES = 1024 * 1024;
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

export function isLocalBind(host) {
  return LOCAL_HOSTS.has(String(host).toLowerCase());
}

export const MIN_TOKEN_LENGTH = 32;
// The token is also a path segment: only characters that need no URL encoding.
const TOKEN_CHARS = /^[A-Za-z0-9._~-]+$/;

export class TokenError extends Error {
  constructor(message) {
    super(message);
    this.name = 'TokenError';
  }
}

// Never echoes the token.
export function validateToken(token) {
  if (typeof token !== 'string' || token.length === 0) {
    throw new TokenError('HTTP token is empty');
  }
  if (token.length < MIN_TOKEN_LENGTH) throw new TokenError(`HTTP token too short: ${token.length} chars, at least ${MIN_TOKEN_LENGTH} required`);
  if (!TOKEN_CHARS.test(token)) throw new TokenError('HTTP token may contain only A-Z a-z 0-9 . _ ~ - (it is also a URL path segment)');
  return token;
}

// Constant time for any lengths: compare SHA-256 digests (equal-length buffers).
export function sameSecret(given, token) {
  const a = createHash('sha256').update(String(given)).digest();
  const b = createHash('sha256').update(token).digest();
  return timingSafeEqual(a, b);
}

const PRIVATE_PREFIX = '/private_';
const MCP_SUFFIX = '/mcp';

// 'ok' | 'not_found' | 'unauthorized'
export function authorize(req, token) {
  let pathname;
  try {
    pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
  } catch {
    return 'not_found';
  }
  if (pathname.startsWith('/.well-known/')) return 'not_found';
  if (pathname.startsWith(PRIVATE_PREFIX) && pathname.endsWith(MCP_SUFFIX)) {
    const candidate = pathname.slice(PRIVATE_PREFIX.length, -MCP_SUFFIX.length);
    return sameSecret(candidate, token) ? 'ok' : 'not_found';
  }
  if (pathname === MCP_SUFFIX) {
    const header = req.headers.authorization;
    if (header === undefined) return 'not_found';
    const m = /^Bearer[ \t]+(\S+)[ \t]*$/i.exec(header);
    return m && sameSecret(m[1], token) ? 'ok' : 'unauthorized';
  }
  return 'not_found';
}

function bare(res, status) {
  res.writeHead(status, { 'content-length': '0', 'cache-control': 'no-store' });
  res.end();
}

function jsonRpcError(code, message) {
  return JSON.stringify({ jsonrpc: '2.0', error: { code, message }, id: null });
}

// Printable ASCII only, at most `max` chars.
function clean(value, max) {
  const s = String(value).replace(/[^\x20-\x7e]/g, '?');
  return s.length > max ? `${s.slice(0, max)}...` : s;
}

function rpcMethodOf(body) {
  if (Array.isArray(body)) return 'batch';
  return body && typeof body === 'object' && typeof body.method === 'string' ? body.method : null;
}

// The JSON-RPC error message of an SDK error answer, read from a clone.
async function sdkReason(response) {
  if (!/json/i.test(response.headers.get('content-type') ?? '')) return null;
  try {
    const message = (await response.clone().json())?.error?.message;
    return typeof message === 'string' ? message : null;
  } catch {
    return null;
  }
}

/**
 * The request listener: auth front → (localhost bind only) Host/Origin guards → body
 * → MCP. `log` receives lines without paths or tokens. Returns the listener with
 * `close()` for shutdown and `localGuards` telling whether the guards are armed.
 */
export function createHttpHandler(ctx, { token, host = DEFAULT_HOST, log = () => {} }) {
  validateToken(token);
  const mcp = createMcpHandler(() => createServer({ ...ctx, remote: true }), { maxRequestBodySize: MAX_REQUEST_BODY_BYTES });
  const localGuards = isLocalBind(host);
  const validateHost = localGuards ? localhostHostValidation() : null;
  const validateOrigin = localGuards ? localhostOriginValidation() : null;

  // Called once per answer with status >= 400, before or right after it is written.
  const logAnswer = (req, status, reason, rpc = null) => {
    let line = `cheap-eyes: http ${req.method} ${status} (${clean(reason ?? http.STATUS_CODES[status] ?? 'error', 160)})`;
    if (rpc !== null) line += ` rpc ${clean(rpc, 64)}`;
    const version = req.headers['mcp-protocol-version'];
    if (version !== undefined) line += ` MCP-Protocol-Version ${clean(version, 40)}`;
    log(line.replaceAll(token, '[token]'));
  };

  const listener = async (req, res) => {
    const verdict = authorize(req, token);
    // Not logged: a public server gets scanner traffic.
    if (verdict === 'not_found') return bare(res, 404);
    if (verdict === 'unauthorized') {
      logAnswer(req, 401, 'wrong bearer token');
      return bare(res, 401);
    }
    // The guards answer a rejected request with 403 themselves and return false.
    if (validateHost && !validateHost(req, res)) return logAnswer(req, 403, 'Host not local');
    if (validateOrigin && !validateOrigin(req, res)) return logAnswer(req, 403, 'Origin not local');

    let parsedBody;
    let rpc = null;
    const method = (req.method ?? 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') {
      const read = await readBody(req, { limit: MAX_REQUEST_BODY_BYTES });
      if (read.aborted) return;
      if (!read.ok) {
        logAnswer(req, 413, `request body over ${MAX_REQUEST_BODY_BYTES} bytes`);
        const payload = jsonRpcError(-32000, `Payload Too Large: Request body must not exceed ${MAX_REQUEST_BODY_BYTES} bytes`);
        return sendTooLarge(req, res, 413, { 'content-type': 'application/json' }, payload, read.destroy);
      }
      // An empty body or a non-JSON Content-Type goes on unparsed: the SDK answers it.
      if (read.body.length > 0 && isJsonContentType(req.headers['content-type'])) {
        try {
          parsedBody = JSON.parse(new TextDecoder().decode(read.body));
        } catch {
          logAnswer(req, 400, 'invalid JSON');
          const payload = jsonRpcError(-32700, 'Parse error: the request body is not valid JSON');
          res.writeHead(400, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) });
          return res.end(payload);
        }
        rpc = rpcMethodOf(parsedBody);
      }
    }

    const nodeHandler = toNodeHandler(
      {
        fetch: async (request, options) => {
          const response = await mcp.fetch(request, options);
          if (response.status >= 400) logAnswer(req, response.status, await sdkReason(response), rpc);
          return response;
        },
      },
      {
        maxRequestBodySize: MAX_REQUEST_BODY_BYTES,
        // The adapter's own 500: the request could not be converted or fetch threw.
        onerror: (e) => logAnswer(req, 500, `failed: ${e?.name ?? 'Error'}`, rpc),
      },
    );
    try {
      await nodeHandler(req, res, parsedBody);
    } catch (e) {
      if (!res.headersSent) {
        logAnswer(req, 500, `failed: ${e?.name ?? 'Error'}`, rpc);
        bare(res, 500);
      } else {
        log(`cheap-eyes: http ${req.method} failed: ${e?.name ?? 'Error'}`);
        res.end();
      }
    }
  };
  listener.close = () => mcp.close();
  listener.localGuards = localGuards;
  return listener;
}

export function bindDescription(host, localGuards) {
  return localGuards
    ? `${host} (localhost Host/Origin checks on)`
    : `${host} (no Host/Origin checks: non-local bind, the token protects the server)`;
}

export function startHttp(ctx, { port, host = DEFAULT_HOST, token, log = (m) => console.error(m) }) {
  const listener = createHttpHandler(ctx, { token, host, log });
  const server = http.createServer(listener);
  server.on('close', () => void listener.close());
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve({ server, localGuards: listener.localGuards });
    });
  });
}
