import fs from 'node:fs';
import { createRuntime } from '../core/runtime.mjs';
import { WereadError } from '../core/errors.mjs';
import { runMcpStdio } from '../mcp/server.mjs';

const HELP = {
  name: 'weread-headless',
  primitives: ['session', 'gateway', 'reader', 'mutate', 'raw', 'mcp'],
  usage: [
    'weread-headless session <status|login|refresh|close|configure> [--json <json>]',
    'weread-headless gateway catalog',
    'weread-headless gateway <api_name> [--json <json>] [--param k=v]',
    'weread-headless reader <read|locate|cache-list|cache-clear|resolve_encode_id> [--json <json>]',
    'weread-headless mutate <add_bookmark|update_bookmark|remove_bookmark|add_review|delete_review|list_comments|add_comment|add_to_shelf|remove_from_shelf|import_book|archive_books|delete_archive|update_progress> [--json <json>]',
    'weread-headless raw <web-http|client-http|gateway-http|web-catalog|extract-web-catalog|client-catalog|page-eval|cdp> [--json <json>]',
    'weread-headless mcp',
  ],
};

function parseValue(raw) {
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  if (raw === 'null') return null;
  if (/^-?\d+(\.\d+)?$/.test(raw)) return Number(raw);
  return raw;
}

function parseFlags(tokens) {
  let jsonPayload = {};
  const extra = {};
  let homeDir;
  let positional = [];

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token === '--json' || token === '-j') {
      const next = tokens[++i];
      if (next === undefined) throw new WereadError('MISSING_FLAG_VALUE', '--json requires a JSON string');
      jsonPayload = JSON.parse(next);
    } else if (token === '--json-file') {
      const file = tokens[++i];
      if (!file) throw new WereadError('MISSING_FLAG_VALUE', '--json-file requires a path');
      jsonPayload = JSON.parse(fs.readFileSync(file, 'utf8'));
    } else if (token === '--param' || token === '-p') {
      const pair = tokens[++i];
      if (!pair || !pair.includes('=')) throw new WereadError('INVALID_PARAM', '--param must be key=value');
      const eq = pair.indexOf('=');
      extra[pair.slice(0, eq)] = parseValue(pair.slice(eq + 1));
    } else if (token === '--home') {
      homeDir = tokens[++i];
    } else if (token.startsWith('--')) {
      const eq = token.indexOf('=');
      if (eq !== -1) {
        extra[token.slice(2, eq)] = parseValue(token.slice(eq + 1));
      } else {
        const next = tokens[i + 1];
        if (next !== undefined && !next.startsWith('--')) {
          extra[token.slice(2)] = parseValue(tokens[++i]);
        } else {
          extra[token.slice(2)] = true;
        }
      }
    } else {
      positional.push(token);
    }
  }

  return { jsonPayload, extra, homeDir, positional };
}

export async function runCli(argv = process.argv.slice(2), { stdout = process.stdout, stderr = process.stderr } = {}) {
  const [group, ...rest] = argv;
  if (!group || group === '--help' || group === '-h' || group === 'help') {
    stdout.write(JSON.stringify(HELP, null, 2) + '\n');
    return 0;
  }

  const { jsonPayload, extra, homeDir, positional } = parseFlags(rest);
  if (group === 'mcp') {
    const runtime = createRuntime({ homeDir });
    await runMcpStdio({ runtime, redirectConsole: true });
    return 0;
  }

  const runtime = createRuntime({ homeDir });
  try {
    let result;
    if (group === 'gateway') {
      const first = positional[0];
      if (!first) throw new WereadError('MISSING_SUBCOMMAND', 'gateway requires "catalog" or an api_name like /shelf/sync');
      if (first === 'catalog') {
        result = await runtime.dispatch('gateway', { action: 'catalog' });
      } else if (first === 'call') {
        const apiName = positional[1];
        const params = { ...jsonPayload, ...extra };
        result = await runtime.dispatch('gateway', { action: 'call', api_name: apiName, params });
      } else {
        const params = { ...jsonPayload, ...extra };
        result = await runtime.dispatch('gateway', { action: 'call', api_name: first, params });
      }
    } else if (group === 'session' || group === 'reader' || group === 'mutate' || group === 'raw') {
      const action = positional[0];
      const args = { ...jsonPayload, ...extra, ...(action ? { action } : {}) };
      result = await runtime.dispatch(group, args);
    } else {
      throw new WereadError('UNKNOWN_COMMAND', `Unknown command: ${group}`, { details: { help: HELP.usage } });
    }

    stdout.write(JSON.stringify(result, null, 2) + '\n');
    return result?.ok === false ? 1 : 0;
  } catch (err) {
    const payload =
      err instanceof WereadError
        ? err.toJSON()
        : { ok: false, code: err?.code || 'CLI_ERROR', message: err instanceof Error ? err.message : String(err) };
    stderr.write(JSON.stringify(payload, null, 2) + '\n');
    return 1;
  } finally {
    await runtime.dispose().catch(() => {});
  }
}
