import fs from 'node:fs';
import { DEFAULT_UA, WEREAD_ORIGIN, detectBrowserExecutable } from './config.mjs';
import { WereadError } from './errors.mjs';

export const PRE_RENDER_INIT_SCRIPT = `(() => {
  if (window.__weread_hook_installed) return;
  window.__weread_hook_installed = true;
  window.__weread_caps = Array.isArray(window.__weread_caps) ? window.__weread_caps : [];
  const desc = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML');
  if (!desc || typeof desc.set !== 'function') return;
  const origSet = desc.set;
  Object.defineProperty(Element.prototype, 'innerHTML', {
    configurable: true,
    enumerable: desc.enumerable,
    get: desc.get,
    set(val) {
      try {
        const id = typeof this.id === 'string' ? this.id : '';
        const cls = typeof this.className === 'string' ? this.className : '';
        if (
          typeof val === 'string' &&
          val.length > 100 &&
          (id.includes('preRenderContent') || cls.includes('preRenderContent'))
        ) {
          window.__weread_caps.push({
            html: val,
            ts: Date.now(),
            url: String(location.href),
            id,
          });
          if (window.__weread_caps.length > 32) {
            window.__weread_caps.splice(0, window.__weread_caps.length - 32);
          }
        }
      } catch {}
      return origSet.call(this, val);
    },
  });
})();`;

export function shouldBlockGhostRequest(url, method) {
  if (String(method || '').toUpperCase() !== 'POST') return false;
  try {
    const parsed = new URL(url);
    return parsed.pathname === '/web/book/read';
  } catch {
    return false;
  }
}

export async function attachGhostModeRoute(target) {
  await target.route('**/web/book/read*', async (route) => {
    const req = route.request();
    if (shouldBlockGhostRequest(req.url(), req.method())) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: '{"errCode":0}',
      });
      return;
    }
    await route.continue();
  });
}

async function loadChromium() {
  const mod = await import('playwright-core');
  return mod.chromium;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function createBrowserSession({
  paths,
  configStore,
  chromiumImpl = null,
} = {}) {
  let queue = Promise.resolve();
  let state = {
    browser: null,
    context: null,
    page: null,
    headless: true,
    ghostMode: true,
    cdpSession: null,
  };

  function enqueue(fn) {
    const run = queue.then(() => fn());
    queue = run.catch(() => {});
    return run;
  }

  function resolveUserAgent() {
    const cfg = configStore ? configStore.get() : {};
    return cfg.userAgent || DEFAULT_UA;
  }

  function resolveExecutable() {
    const cfg = configStore ? configStore.get() : {};
    const exe = detectBrowserExecutable(cfg.browserExecutable || '');
    if (!exe) {
      throw new WereadError(
        'BROWSER_NOT_FOUND',
        'No system Edge or Chrome executable found. Set WEREAD_BROWSER_EXE.',
      );
    }
    return exe;
  }

  async function closeUnlocked() {
    const { browser, context, cdpSession } = state;
    state = {
      browser: null,
      context: null,
      page: null,
      headless: true,
      ghostMode: true,
      cdpSession: null,
    };
    if (cdpSession && typeof cdpSession.detach === 'function') {
      await cdpSession.detach().catch(() => {});
    }
    if (context && typeof context.close === 'function') {
      await context.close().catch(() => {});
    }
    if (browser && typeof browser.close === 'function') {
      await browser.close().catch(() => {});
    }
  }

  async function ensureContextUnlocked({ headless = true, ghostMode = true } = {}) {
    const connected = state.browser && (typeof state.browser.isConnected !== 'function' || state.browser.isConnected());
    if (connected && state.context && state.headless === headless && state.ghostMode === ghostMode) {
      if (!state.page || (typeof state.page.isClosed === 'function' && state.page.isClosed())) {
        state.page = await state.context.newPage();
      }
      return state;
    }

    await closeUnlocked();

    const chromium = chromiumImpl || (await loadChromium());
    const executablePath = resolveExecutable();
    const userAgent = resolveUserAgent();

    const browser = await chromium.launch({
      headless,
      executablePath,
      args: ['--no-first-run', '--no-default-browser-check'],
    });

    const contextOptions = {
      userAgent,
      ...(fs.existsSync(paths.stateFile) ? { storageState: paths.stateFile } : {}),
    };
    const context = await browser.newContext(contextOptions);
    await context.addInitScript(PRE_RENDER_INIT_SCRIPT);
    if (ghostMode) {
      await attachGhostModeRoute(context);
    }
    const page = await context.newPage();

    state = {
      browser,
      context,
      page,
      headless,
      ghostMode,
      cdpSession: null,
    };
    return state;
  }

  async function login({ timeoutMs = 180000 } = {}) {
    return enqueue(async () => {
      const userAgent = resolveUserAgent();
      const s = await ensureContextUnlocked({ headless: false, ghostMode: true });
      await s.page.goto(`${WEREAD_ORIGIN}/`, { waitUntil: 'domcontentloaded' });

      const deadline = Date.now() + timeoutMs;
      let wrVid = '';
      let cookies = [];
      while (Date.now() < deadline) {
        cookies = await s.context.cookies(WEREAD_ORIGIN);
        const vid = cookies.find((c) => c.name === 'wr_vid' && c.value);
        const skey = cookies.find((c) => c.name === 'wr_skey' && c.value);
        if (vid && skey) {
          wrVid = vid.value;
          break;
        }
        await sleep(1000);
      }

      if (!wrVid) {
        await closeUnlocked();
        throw new WereadError('LOGIN_TIMEOUT', `WeRead login cookies not detected within ${timeoutMs}ms`);
      }

      fs.mkdirSync(paths.stateDir, { recursive: true });
      await s.context.storageState({ path: paths.stateFile });
      if (configStore) {
        configStore.update({ userAgent });
      }
      await closeUnlocked();

      return {
        ok: true,
        stateFile: paths.stateFile,
        wrVid,
        cookieCount: cookies.length,
        userAgent,
      };
    });
  }

  async function refreshSkey({ timeoutMs = 30000 } = {}) {
    return enqueue(async () => {
      if (!fs.existsSync(paths.stateFile)) {
        throw new WereadError('NOT_LOGGED_IN', `Storage state file not found: ${paths.stateFile}`);
      }
      const s = await ensureContextUnlocked({ headless: true, ghostMode: true });
      await s.page.goto(`${WEREAD_ORIGIN}/`, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
      await sleep(2500);
      const cookies = await s.context.cookies(WEREAD_ORIGIN);
      const hasSkey = cookies.some((c) => c.name === 'wr_skey' && c.value);
      fs.mkdirSync(paths.stateDir, { recursive: true });
      await s.context.storageState({ path: paths.stateFile });
      return {
        ok: true,
        refreshedAt: new Date().toISOString(),
        hasSkey,
        cookieCount: cookies.length,
      };
    });
  }

  async function getPage({ headless = true, ghostMode = true } = {}) {
    return enqueue(async () => {
      const s = await ensureContextUnlocked({ headless, ghostMode });
      return s.page;
    });
  }

  async function evalInPage({ expression, arg = undefined, url = null, ghostMode = true, headless = true } = {}) {
    if (typeof expression !== 'string' || expression.trim().length === 0) {
      throw new WereadError('INVALID_EXPRESSION', 'expression must be a non-empty string');
    }
    return enqueue(async () => {
      const s = await ensureContextUnlocked({ headless, ghostMode });
      if (url) {
        await s.page.goto(url, { waitUntil: 'domcontentloaded' });
      }
      const result = await s.page.evaluate(
        ({ expr, val }) => {
          const fn = new Function('arg', `return (${expr});`);
          return fn(val);
        },
        { expr: expression, val: arg },
      );
      return {
        ok: true,
        url: s.page.url(),
        result,
      };
    });
  }

  async function sendCdp({ method, params = {}, url = null, ghostMode = true, headless = true } = {}) {
    if (typeof method !== 'string' || method.trim().length === 0) {
      throw new WereadError('INVALID_CDP_METHOD', 'CDP method must be a non-empty string');
    }
    return enqueue(async () => {
      const s = await ensureContextUnlocked({ headless, ghostMode });
      if (url) {
        await s.page.goto(url, { waitUntil: 'domcontentloaded' });
      }
      if (!s.cdpSession) {
        s.cdpSession = await s.context.newCDPSession(s.page);
      }
      const result = await s.cdpSession.send(method, params);
      return {
        ok: true,
        method,
        url: s.page.url(),
        result,
      };
    });
  }

  async function close() {
    return enqueue(() => closeUnlocked());
  }

  function status() {
    const connected = Boolean(
      state.browser && (typeof state.browser.isConnected !== 'function' || state.browser.isConnected()),
    );
    const cfg = configStore ? configStore.get() : {};
    return {
      connected,
      headless: state.headless,
      ghostMode: state.ghostMode,
      browserExecutable: detectBrowserExecutable(cfg.browserExecutable || ''),
      stateFile: paths.stateFile,
      stateExists: fs.existsSync(paths.stateFile),
    };
  }

  return {
    enqueue,
    ensureContextUnlocked,
    login,
    refreshSkey,
    getPage,
    evalInPage,
    sendCdp,
    close,
    status,
    getState() {
      return state;
    },
  };
}
