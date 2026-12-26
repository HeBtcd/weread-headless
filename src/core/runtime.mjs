import { createBrowserSession } from './browser.mjs';
import { KNOWN_CLIENT_CATALOG, createClientHttpClient } from './client-http.mjs';
import { createConfigStore, resolvePaths } from './config.mjs';
import { WereadError } from './errors.mjs';
import { KNOWN_GATEWAY_CATALOG, createGatewayClient } from './gateway.mjs';
import { createMutator } from './mutate.mjs';
import { createReader } from './reader.mjs';
import { extractLiveWebCatalog } from './web-extractor.mjs';
import { KNOWN_WEB_CATALOG, WEB_CATALOG_META, createWebHttpClient } from './web-http.mjs';

export function createRuntime({
  homeDir = undefined,
  fetchImpl = globalThis.fetch,
  chromiumImpl = null,
} = {}) {
  const paths = resolvePaths(homeDir);
  const configStore = createConfigStore(paths);
  const gateway = createGatewayClient({ paths, configStore, fetchImpl });
  const browserSession = createBrowserSession({ paths, configStore, chromiumImpl });
  const webHttp = createWebHttpClient({ paths, configStore, browserSession, fetchImpl });
  const clientHttp = createClientHttpClient({ configStore, fetchImpl });
  const reader = createReader({ paths, gateway, webHttp, browserSession });
  const mutate = createMutator({ webHttp, clientHttp, reader, browserSession });

  function getSessionStatus() {
    const cfg = configStore.get();
    const cookies = webHttp.loadCookieHeader();
    const browser = browserSession.status();
    return {
      ok: true,
      homeDir: paths.homeDir,
      configFile: paths.configFile,
      stateFile: paths.stateFile,
      hasApiKey: Boolean(cfg.apiKey),
      skillVersion: cfg.skillVersion,
      userAgent: cfg.userAgent,
      cookies: {
        exists: cookies.exists,
        count: cookies.count,
        hasWrVid: Boolean(cookies.wrVid),
        hasWrSkey: Boolean(cookies.wrSkey),
        wrVid: cookies.wrVid || null,
      },
      client: {
        hasCredentials: Boolean(cfg.clientVid && cfg.clientSkey),
        vid: cfg.clientVid || null,
        version: cfg.clientVersion,
        userAgent: cfg.clientUserAgent,
      },
      browser,
    };
  }

  async function dispatch(toolName, args = {}) {
    switch (toolName) {
      case 'session': {
        const action = args.action || 'status';
        if (action === 'status') return getSessionStatus();
        if (action === 'login') return browserSession.login({ timeoutMs: args.timeoutMs });
        if (action === 'refresh') return browserSession.refreshSkey({ timeoutMs: args.timeoutMs });
        if (action === 'close') {
          await browserSession.close();
          return { ok: true, closed: true };
        }
        if (action === 'configure') {
          const patch = {};
          if (typeof args.apiKey === 'string') patch.apiKey = args.apiKey;
          if (typeof args.skillVersion === 'string') patch.skillVersion = args.skillVersion;
          if (typeof args.userAgent === 'string') patch.userAgent = args.userAgent;
          if (typeof args.browserExecutable === 'string') patch.browserExecutable = args.browserExecutable;
          if (typeof args.clientVid === 'string') patch.clientVid = args.clientVid;
          if (typeof args.clientSkey === 'string') patch.clientSkey = args.clientSkey;
          if (typeof args.clientVersion === 'string') patch.clientVersion = args.clientVersion;
          if (typeof args.clientUserAgent === 'string') patch.clientUserAgent = args.clientUserAgent;
          const saved = configStore.update(patch);
          return { ok: true, configFile: paths.configFile, updatedKeys: Object.keys(patch), skillVersion: saved.skillVersion };
        }
        throw new WereadError('UNKNOWN_SESSION_ACTION', `Unknown session action: ${action}`);
      }

      case 'gateway': {
        const action = args.action || 'call';
        if (action === 'catalog') {
          return { ok: true, count: KNOWN_GATEWAY_CATALOG.length, endpoints: KNOWN_GATEWAY_CATALOG };
        }
        if (action === 'call') {
          return gateway.call(args.api_name ?? args.apiName, args.params ?? {}, {
            apiKey: args.apiKey,
            skillVersion: args.skillVersion,
          });
        }
        throw new WereadError('UNKNOWN_GATEWAY_ACTION', `Unknown gateway action: ${action}`);
      }

      case 'reader': {
        const action = args.action || 'read';
        if (action === 'read') return reader.readChapter(args);
        if (action === 'locate') return reader.locate(args);
        if (action === 'cache_list' || action === 'cache-list') return reader.listCache();
        if (action === 'cache_clear' || action === 'cache-clear') return reader.clearCache(args);
        if (action === 'resolve_encode_id') {
          const encodeId = await reader.resolveEncodeId(args);
          return { ok: true, bookId: args.bookId ?? null, encodeId };
        }
        throw new WereadError('UNKNOWN_READER_ACTION', `Unknown reader action: ${action}`);
      }

      case 'mutate': {
        const action = args.action;
        if (action === 'add_bookmark' || action === 'addBookmark') return mutate.addBookmark(args);
        if (action === 'update_bookmark' || action === 'updateBookmark') return mutate.updateBookmark(args);
        if (action === 'remove_bookmark' || action === 'removeBookmark') return mutate.removeBookmark(args);
        if (action === 'add_review' || action === 'addReview') return mutate.addReview(args);
        if (action === 'delete_review' || action === 'deleteReview') return mutate.deleteReview(args);
        if (action === 'list_comments' || action === 'listComments') return mutate.listComments(args);
        if (action === 'add_comment' || action === 'addComment') return mutate.addComment(args);
        if (action === 'add_to_shelf' || action === 'addToShelf') return mutate.addToShelf(args);
        if (action === 'remove_from_shelf' || action === 'removeFromShelf') return mutate.removeFromShelf(args);
        if (action === 'import_book' || action === 'importBook') return mutate.importBook(args);
        if (action === 'archive_books' || action === 'archiveBooks') return mutate.archiveBooks(args);
        if (action === 'delete_archive' || action === 'deleteArchive') return mutate.deleteArchive(args);
        if (action === 'update_progress' || action === 'updateProgress') return mutate.updateProgress(args);
        throw new WereadError('UNKNOWN_MUTATE_ACTION', `Unknown mutate action: ${action}`);
      }

      case 'raw': {
        const action = args.action;
        if (action === 'web_http' || action === 'web-http') {
          return webHttp.request(args.method || 'GET', args.path || args.url, {
            query: args.query,
            body: args.body,
            headers: args.headers,
            autoRefresh: args.autoRefresh !== false,
          });
        }
        if (action === 'client_http' || action === 'client-http') {
          return clientHttp.request(args.method || 'GET', args.path || args.url, {
            query: args.query,
            body: args.body,
            headers: args.headers,
            vid: args.vid,
            skey: args.skey,
            clientVersion: args.clientVersion,
            clientUserAgent: args.clientUserAgent,
          });
        }
        if (action === 'web_catalog' || action === 'web-catalog') {
          return { ok: true, ...WEB_CATALOG_META, endpoints: KNOWN_WEB_CATALOG };
        }
        if (action === 'extract_web_catalog' || action === 'extract-web-catalog') {
          const catalog = await extractLiveWebCatalog({ fetchImpl });
          return { ok: true, ...catalog };
        }
        if (action === 'client_catalog' || action === 'client-catalog') {
          return { ok: true, count: KNOWN_CLIENT_CATALOG.length, endpoints: KNOWN_CLIENT_CATALOG };
        }
        if (action === 'gateway_http' || action === 'gateway-http') {
          return gateway.call(args.api_name ?? args.apiName, args.params ?? {}, {
            apiKey: args.apiKey,
            skillVersion: args.skillVersion,
          });
        }
        if (action === 'page_eval' || action === 'page-eval') {
          return browserSession.evalInPage({
            expression: args.expression,
            arg: args.arg,
            url: args.url ?? null,
            ghostMode: args.ghostMode !== false,
            headless: args.headless !== false,
          });
        }
        if (action === 'cdp') {
          return browserSession.sendCdp({
            method: args.method,
            params: args.params ?? {},
            url: args.url ?? null,
            ghostMode: args.ghostMode !== false,
            headless: args.headless !== false,
          });
        }
        throw new WereadError('UNKNOWN_RAW_ACTION', `Unknown raw action: ${action}`);
      }

      default:
        throw new WereadError('UNKNOWN_TOOL', `Unknown tool: ${toolName}`);
    }
  }

  async function readResource(uri) {
    if (uri === 'weread://catalog/gateway') {
      return {
        contents: [
          {
            uri,
            mimeType: 'application/json',
            text: JSON.stringify(KNOWN_GATEWAY_CATALOG, null, 2),
          },
        ],
      };
    }
    if (uri === 'weread://catalog/web') {
      return {
        contents: [
          {
            uri,
            mimeType: 'application/json',
            text: JSON.stringify(KNOWN_WEB_CATALOG, null, 2),
          },
        ],
      };
    }
    if (uri === 'weread://catalog/client') {
      return {
        contents: [
          {
            uri,
            mimeType: 'application/json',
            text: JSON.stringify(KNOWN_CLIENT_CATALOG, null, 2),
          },
        ],
      };
    }
    let parsed;
    try {
      parsed = new URL(uri);
    } catch {
      throw new WereadError('INVALID_RESOURCE_URI', `Invalid resource URI: ${uri}`);
    }
    if (parsed.protocol !== 'weread:' || parsed.hostname !== 'chapter') {
      throw new WereadError('RESOURCE_NOT_FOUND', `Unknown resource URI: ${uri}`);
    }
    const segments = parsed.pathname.split('/').filter(Boolean).map((s) => decodeURIComponent(s));
    if (segments.length !== 2) {
      throw new WereadError('INVALID_RESOURCE_URI', `Chapter URI must be weread://chapter/{bookId}/{chapterUid}: ${uri}`);
    }
    const [bookId, chapterUid] = segments;
    const hit = reader.readCachedChapter(bookId, chapterUid);
    if (!hit) {
      throw new WereadError('RESOURCE_NOT_FOUND', `Cached chapter not found: ${bookId}/${chapterUid}`);
    }
    const layer = parsed.searchParams.get('layer') || 'text';
    if (layer === 'full') {
      return {
        contents: [
          {
            uri,
            mimeType: 'application/json',
            text: JSON.stringify(hit.record),
          },
        ],
      };
    }
    if (layer === 'coIndex') {
      return {
        contents: [
          {
            uri,
            mimeType: 'application/json',
            text: JSON.stringify(hit.record.coIndex),
          },
        ],
      };
    }
    if (layer === 'rawHtml') {
      return {
        contents: [
          {
            uri,
            mimeType: 'text/html',
            text: hit.record.rawHtml ?? '',
          },
        ],
      };
    }
    const fullText = hit.record.text ?? hit.record.coIndex?.text ?? '';
    const offsetParam = parsed.searchParams.get('offset');
    const limitParam = parsed.searchParams.get('limit');
    const offset = offsetParam !== null ? Math.max(0, Number.parseInt(offsetParam, 10) || 0) : 0;
    const limit = limitParam !== null ? Math.max(1, Number.parseInt(limitParam, 10) || fullText.length || 1) : fullText.length;
    const text = fullText.slice(offset, offset + limit);
    return {
      contents: [
        {
          uri,
          mimeType: 'text/plain; charset=utf-8',
          text,
        },
      ],
    };
  }

  async function dispose() {
    await browserSession.close();
  }

  return {
    paths,
    configStore,
    gateway,
    browserSession,
    webHttp,
    clientHttp,
    reader,
    mutate,
    getSessionStatus,
    dispatch,
    readResource,
    dispose,
  };
}
