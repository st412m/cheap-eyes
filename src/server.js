// MCP server factory. One instance per connection (stdio) or per request (HTTP).
import { McpServer } from '@modelcontextprotocol/server';
import { InputError } from './errors.js';
import { eyesRun } from './run.js';
import { eyesResult } from './result-tool.js';
import { signInNoticeFor } from './signin.js';
import { eyesStats } from './stats.js';
import { TOOL_DEFS } from './tools.js';
import { VERSION } from './version.js';

function text(t, isError = false) {
  return { ...(isError ? { isError: true } : {}), content: [{ type: 'text', text: t }] };
}

function notImplemented(name) {
  return async () => text(`${name}: not implemented in this build yet`, true);
}

// Refusals go back as tool errors; anything else is logged and reported briefly.
function guarded(name, fn) {
  return async (args, extra, ctx) => {
    try {
      return await fn(args, extra, ctx);
    } catch (e) {
      if (e instanceof InputError) return text(`${name}: ${e.message}`, true);
      console.error(`cheap-eyes: ${name} failed: ${e?.stack ?? e}`);
      return text(`${name}: internal error: ${e?.message ?? e}`, true);
    }
  };
}

export const DEFAULT_HANDLERS = {
  // A sign-in from the chat finished since the last call: said first, once.
  eyes_run: async (args, _extra, ctx) => {
    const header = (await eyesRun(args, ctx)).header;
    const notice = signInNoticeFor(ctx);
    return text(notice ? `${notice}\n${header}` : header);
  },
  eyes_result: async (args, _extra, ctx) => text(await eyesResult(args, ctx)),
  eyes_stats: async (args, _extra, ctx) => text(await eyesStats(args, ctx)),
};

// Setup state (stdio with settings that cannot be used): the tool list is served so
// the client shows the server, and every call answers with `message`, which ends
// with the action.
export function setupHandlers(message) {
  const refuse = async () => {
    throw new InputError(message);
  };
  return Object.fromEntries(Object.keys(TOOL_DEFS).map((name) => [name, refuse]));
}

// Cap on array elements plus object members in one tool call's arguments, checked by
// the SDK before validation (GHSA-46jr-4wx8-v453); far above any real call.
export const MAX_TOOL_INPUT_ELEMENTS = 2000;

// Where the files are read, for the client's agent: a client may have a remote and a
// local cheap-eyes at once (cheap-eyes and cheap-eyes-local).
export function serverInstructions({ remote = false } = {}) {
  if (remote) return 'cheap-eyes over HTTP: reads files on the server only, not on the client\'s machine. Paths name files on the server; a local cheap-eyes, if the client has one, reads the files on the client\'s computer.';
  return 'cheap-eyes over stdio: reads files on this computer, the one the client runs on. Paths name files here.';
}

// `ctx` carries the loaded config and resolved dirs; `ctx.remote` marks the HTTP server.
export function createServer(ctx, handlers = DEFAULT_HANDLERS) {
  const server = new McpServer({ name: 'cheap-eyes', version: VERSION }, { capabilities: { tools: {} }, maxToolInputElements: MAX_TOOL_INPUT_ELEMENTS, instructions: serverInstructions({ remote: !!ctx?.remote }) });
  for (const [name, def] of Object.entries(TOOL_DEFS)) {
    const handler = guarded(name, handlers[name] ?? notImplemented(name));
    server.registerTool(name, def, (args, extra) => handler(args, extra, ctx));
  }
  return server;
}
