import { createInterface } from 'node:readline';
import { isPlainObject } from '../core/errors.mjs';
import { createRuntime } from '../core/runtime.mjs';
import {
  DEFAULT_PROTOCOL_VERSION,
  MCP_RESOURCES,
  MCP_RESOURCE_TEMPLATES,
  MCP_TOOLS,
  SERVER_INSTRUCTIONS,
  SUPPORTED_PROTOCOL_VERSIONS,
  getPackageVersion,
} from './spec.mjs';

const VALID_TOOL_NAMES = new Set(MCP_TOOLS.map((t) => t.name));

function okRpc(id, result) {
  return { jsonrpc: '2.0', id, result };
}

function errRpc(id, code, message, data = undefined) {
  const err = { code, message };
  if (data !== undefined) err.data = data;
  return { jsonrpc: '2.0', id, error: err };
}

function toolSuccessResult(payload) {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload) }],
    structuredContent: payload,
  };
}

function toolErrorResult(error) {
  const payload =
    typeof error?.toJSON === 'function'
      ? error.toJSON()
      : {
          ok: false,
          code: error?.code ?? 'TOOL_ERROR',
          message: error?.message ?? String(error),
          ...(error?.details !== undefined ? { details: error.details } : {}),
        };
  return {
    isError: true,
    content: [{ type: 'text', text: JSON.stringify(payload) }],
    structuredContent: payload,
  };
}

export function createMcpHandler({
  runtime = createRuntime(),
  name = 'weread-headless',
  version = getPackageVersion(),
  instructions = SERVER_INSTRUCTIONS,
} = {}) {
  let initialized = false;

  async function handleRequest(msg) {
    if (!isPlainObject(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      const id = isPlainObject(msg) && (typeof msg.id === 'string' || typeof msg.id === 'number') ? msg.id : null;
      return errRpc(id, -32600, 'Invalid JSON-RPC 2.0 request');
    }

    const isNotification = msg.id === undefined || msg.id === null;
    if (isNotification) {
      if (msg.method === 'notifications/initialized') initialized = true;
      return null;
    }

    const id = msg.id;
    const params = msg.params === undefined ? {} : msg.params;

    if (msg.method === 'initialize') {
      const requested = isPlainObject(params) ? params.protocolVersion : undefined;
      const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
        ? requested
        : DEFAULT_PROTOCOL_VERSION;
      initialized = true;
      return okRpc(id, {
        protocolVersion,
        capabilities: {
          tools: { listChanged: false },
          resources: { subscribe: false, listChanged: false },
        },
        serverInfo: { name, version },
        instructions,
      });
    }

    if (msg.method === 'server/discover') {
      return okRpc(id, {
        serverInfo: { name, version },
        protocolVersions: SUPPORTED_PROTOCOL_VERSIONS,
        capabilities: { tools: {}, resources: {} },
        instructions,
      });
    }

    if (msg.method === 'ping') {
      return okRpc(id, {});
    }

    if (msg.method === 'tools/list') {
      return okRpc(id, { tools: MCP_TOOLS });
    }

    if (msg.method === 'tools/call') {
      if (!isPlainObject(params) || typeof params.name !== 'string') {
        return errRpc(id, -32602, 'tools/call requires string "params.name"');
      }
      if (!VALID_TOOL_NAMES.has(params.name)) {
        return errRpc(id, -32602, `Unknown tool: ${params.name}`);
      }
      const args = params.arguments === undefined ? {} : params.arguments;
      if (!isPlainObject(args)) {
        return errRpc(id, -32602, 'tools/call "params.arguments" must be an object');
      }
      try {
        const res = await runtime.dispatch(params.name, args);
        return okRpc(id, toolSuccessResult(res));
      } catch (err) {
        return okRpc(id, toolErrorResult(err));
      }
    }

    if (msg.method === 'resources/list') {
      return okRpc(id, { resources: MCP_RESOURCES });
    }

    if (msg.method === 'resources/templates/list') {
      return okRpc(id, { resourceTemplates: MCP_RESOURCE_TEMPLATES });
    }

    if (msg.method === 'resources/read') {
      if (!isPlainObject(params) || typeof params.uri !== 'string' || !params.uri.length) {
        return errRpc(id, -32602, 'resources/read requires non-empty string "params.uri"');
      }
      try {
        const res = await runtime.readResource(params.uri);
        return okRpc(id, res);
      } catch (err) {
        return errRpc(id, -32002, err instanceof Error ? err.message : String(err), {
          code: err?.code ?? 'RESOURCE_ERROR',
          uri: params.uri,
        });
      }
    }

    return errRpc(id, -32601, `Method not found: ${msg.method}`, { initialized });
  }

  return Object.freeze({ handleRequest, runtime });
}

export async function runMcpStdio({
  input = process.stdin,
  output = process.stdout,
  stderr = process.stderr,
  runtime = createRuntime(),
  redirectConsole = false,
} = {}) {
  const savedLog = console.log;
  const savedInfo = console.info;
  const savedWarn = console.warn;
  if (redirectConsole) {
    const toErr = (...args) => {
      stderr.write(args.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ') + '\n');
    };
    console.log = toErr;
    console.info = toErr;
    console.warn = toErr;
  }

  const handler = createMcpHandler({ runtime });
  const rl = createInterface({ input, crlfDelay: Infinity });
  const inFlight = new Set();
  let writeChain = Promise.resolve();

  function writeFrame(obj) {
    if (!obj) return Promise.resolve();
    const line = JSON.stringify(obj) + '\n';
    const next = writeChain.then(() => {
      if (output.write(line)) return;
      return new Promise((resolveDrain) => output.once('drain', resolveDrain));
    });
    writeChain = next.catch(() => {});
    return next;
  }

  try {
    for await (const rawLine of rl) {
      if (rawLine.trim().length === 0) continue;
      let parsed;
      try {
        parsed = JSON.parse(rawLine);
      } catch (err) {
        writeFrame(errRpc(null, -32700, `Parse error: ${err instanceof Error ? err.message : String(err)}`));
        continue;
      }
      const task = (async () => {
        const resp = await handler.handleRequest(parsed);
        await writeFrame(resp);
      })()
        .catch((err) => {
          const id = isPlainObject(parsed) && (typeof parsed.id === 'string' || typeof parsed.id === 'number') ? parsed.id : null;
          return writeFrame(errRpc(id, -32603, err instanceof Error ? err.message : String(err)));
        })
        .finally(() => {
          inFlight.delete(task);
        });
      inFlight.add(task);
    }
    await Promise.allSettled([...inFlight]);
    await writeChain;
  } finally {
    rl.close();
    if (redirectConsole) {
      console.log = savedLog;
      console.info = savedInfo;
      console.warn = savedWarn;
    }
    await runtime.dispose().catch(() => {});
  }
}
