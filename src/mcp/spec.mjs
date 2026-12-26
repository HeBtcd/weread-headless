import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SUPPORTED_PROTOCOL_VERSIONS = Object.freeze([
  '2025-11-25',
  '2025-06-18',
  '2025-03-26',
  '2024-11-05',
]);

export const DEFAULT_PROTOCOL_VERSION = '2025-11-25';

export function getPackageVersion() {
  try {
    const dir = path.dirname(fileURLToPath(import.meta.url));
    const pkg = JSON.parse(fs.readFileSync(path.resolve(dir, '../../package.json'), 'utf8'));
    return pkg.version || '0.1.0';
  } catch {
    return '0.1.0';
  }
}

export const SERVER_INSTRUCTIONS = [
  'weread-headless exposes 5 orthogonal WeRead domain primitives: session, gateway, reader, mutate, raw.',
  'Ghost Mode is ON by default: only POST /web/book/read is intercepted (GET /web/book/read passes through).',
  'Use gateway for official Agent API Gateway reads (flat params, lossless raw JSON, auto skill_version upgrade on errcode 99).',
  'Use reader to capture encrypted chapter plaintext and lossless data-wr-co coordinates, cached locally and exposed via weread://chapter/{bookId}/{chapterUid}.',
  'Catalogs of verified endpoints and quirks live at weread://catalog/gateway, weread://catalog/web, and weread://catalog/client.',
  'locate returns ALL matches; mutate refuses ambiguous abstract matches unless occurrence or explicit range is supplied, and supports import_book, delete_review, and optional native-client archive_books/delete_archive.',
  'Use raw (web_http, client_http, gateway_http, web_catalog, extract_web_catalog, client_catalog, page_eval, cdp) as a non-exclusive escape hatch for any endpoint or DOM inspection.',
].join(' ');

export const MCP_TOOLS = Object.freeze([
  {
    name: 'session',
    description: 'Manage WeRead auth session, Playwright storage state, browser lifecycle, and configuration.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['status', 'login', 'refresh', 'close', 'configure'],
        },
        timeoutMs: { type: 'number' },
        apiKey: { type: 'string' },
        skillVersion: { type: 'string' },
        vid: { type: 'string' },
        skey: { type: 'string' },
        clientVersion: { type: 'string' },
        clientUserAgent: { type: 'string' },
        userAgent: { type: 'string' },
        browserExecutable: { type: 'string' },
        clientVid: { type: 'string' },
        clientSkey: { type: 'string' },
        clientVersion: { type: 'string' },
        clientUserAgent: { type: 'string' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
  },
  {
    name: 'gateway',
    description: 'Call any endpoint on the official WeRead Agent API Gateway with flat JSON parameters and lossless raw response passthrough.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['call', 'catalog'], default: 'call' },
        api_name: { type: 'string' },
        params: { type: 'object', additionalProperties: true },
        apiKey: { type: 'string' },
        skillVersion: { type: 'string' },
        vid: { type: 'string' },
        skey: { type: 'string' },
        clientVersion: { type: 'string' },
        clientUserAgent: { type: 'string' },
      },
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
  },
  {
    name: 'reader',
    description: 'Capture decrypted WeRead chapter HTML with lossless data-wr-co character coordinates, cache locally, paginate text, and locate all abstract occurrences.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['read', 'locate', 'cache_list', 'cache_clear', 'resolve_encode_id'],
          default: 'read',
        },
        bookId: { type: 'string' },
        encodeId: { type: 'string' },
        chapterUid: { type: ['string', 'number'] },
        chapterTitle: { type: 'string' },
        abstract: { type: 'string' },
        refresh: { type: 'boolean' },
        ghostMode: { type: 'boolean' },
        offset: { type: 'number' },
        limit: { type: 'number' },
        contextChars: { type: 'number' },
        includeCoIndex: { type: 'boolean' },
        includeRawHtml: { type: 'boolean' },
        timeoutMs: { type: 'number' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
  },
  {
    name: 'mutate',
    description: 'Perform exact-coordinate WeRead writes: bookmarks/highlights, thoughts/reviews, comments, shelf edits, and explicitly guarded progress writes.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: [
            'add_bookmark',
            'update_bookmark',
            'remove_bookmark',
            'add_review',
            'delete_review',
            'list_comments',
            'add_comment',
            'add_to_shelf',
            'remove_from_shelf',
            'import_book',
            'archive_books',
            'delete_archive',
            'update_progress',
          ],
        },
        bookId: { type: 'string' },
        bookIds: { type: 'array', items: { type: 'string' } },
        encodeId: { type: 'string' },
        chapterUid: { type: ['string', 'number'] },
        chapterTitle: { type: 'string' },
        range: { type: 'string' },
        abstract: { type: 'string' },
        markText: { type: 'string' },
        occurrence: { type: 'integer', minimum: 1 },
        colorStyle: { type: 'integer', minimum: 1, maximum: 5 },
        style: { type: 'integer', minimum: 0, maximum: 2 },
        bookmarkId: { type: 'string' },
        content: { type: 'string' },
        type: { type: 'integer' },
        isPrivate: { type: 'integer' },
        reviewId: { type: 'string' },
        commentId: { type: 'string' },
        maxIdx: { type: 'integer' },
        count: { type: 'integer' },
        isExpandAll: { type: 'boolean' },
        chapterOffset: { type: 'integer' },
        readingTime: { type: 'integer' },
        allowProgressWrite: { type: 'boolean' },
        filePath: { type: 'string' },
        timeoutMs: { type: 'number' },
        archiveId: { type: 'integer', minimum: 0 },
        name: { type: 'string' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: true,
    },
  },
  {
    name: 'raw',
    description: 'Non-exclusive escape hatch for raw cookie-authenticated web HTTP, gateway HTTP, page JavaScript evaluation, or CDP commands.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['web_http', 'client_http', 'gateway_http', 'web_catalog', 'extract_web_catalog', 'client_catalog', 'page_eval', 'cdp'],
        },
        method: { type: 'string' },
        path: { type: 'string' },
        url: { type: 'string' },
        query: { type: 'object', additionalProperties: true },
        body: {},
        headers: { type: 'object', additionalProperties: true },
        autoRefresh: { type: 'boolean' },
        api_name: { type: 'string' },
        params: { type: 'object', additionalProperties: true },
        apiKey: { type: 'string' },
        skillVersion: { type: 'string' },
        vid: { type: 'string' },
        skey: { type: 'string' },
        clientVersion: { type: 'string' },
        clientUserAgent: { type: 'string' },
        expression: { type: 'string' },
        arg: {},
        ghostMode: { type: 'boolean' },
        headless: { type: 'boolean' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: true,
    },
  },
]);

export const MCP_RESOURCES = Object.freeze([
  {
    uri: 'weread://catalog/gateway',
    name: 'WeRead Gateway Known Catalog',
    description: 'Static reference list of known Agent API Gateway endpoints and verified quirks.',
    mimeType: 'application/json',
  },
  {
    uri: 'weread://catalog/web',
    name: 'WeRead Web Known Catalog',
    description: 'Deterministically extracted catalog of weread.qq.com endpoints and routes from live JS bundles, merged with verified quirks.',
    mimeType: 'application/json',
  },
  {
    uri: 'weread://catalog/client',
    name: 'WeRead Native Client Known Catalog',
    description: 'Static reference list of verified i.weread.qq.com native client endpoints and quirks.',
    mimeType: 'application/json',
  },
]);

export const MCP_RESOURCE_TEMPLATES = Object.freeze([
  {
    uriTemplate: 'weread://chapter/{bookId}/{chapterUid}',
    name: 'Cached WeRead Chapter',
    description: 'Read a locally cached chapter with optional ?offset=&limit=&layer=text|coIndex|rawHtml|full.',
    mimeType: 'text/plain',
  },
]);
