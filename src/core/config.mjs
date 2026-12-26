import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WereadError } from './errors.mjs';

export const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36 Edg/134.0.0.0';

export const DEFAULT_SKILL_VERSION = '1.0.4';
export const GATEWAY_URL = 'https://i.weread.qq.com/api/agent/gateway';
export const WEREAD_ORIGIN = 'https://weread.qq.com';
export const CLIENT_API_ORIGIN = 'https://i.weread.qq.com';
export const DEFAULT_CLIENT_V = '10.2.1.87';
export const DEFAULT_CLIENT_UA = 'WeRead/10.2.1 (iPad; iOS 26.5; Scale/2.00)';

export function resolvePaths(homeDir = process.env.WEREAD_HOME || path.join(os.homedir(), '.weread-headless')) {
  const resolvedHome = path.resolve(homeDir);
  const stateDir = path.join(resolvedHome, 'state');
  const cacheDir = path.join(resolvedHome, 'cache');
  const chaptersDir = path.join(cacheDir, 'chapters');
  return {
    homeDir: resolvedHome,
    stateDir,
    cacheDir,
    chaptersDir,
    stateFile: path.join(stateDir, 'weread-state.json'),
    configFile: path.join(stateDir, 'config.json'),
    bookMapFile: path.join(cacheDir, 'book-map.json'),
  };
}

export function readJsonIfExists(filePath, fallback = null) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw);
  } catch (err) {
    if (err && err.code === 'ENOENT') return fallback;
    throw new WereadError('JSON_READ_ERROR', `Failed to read JSON file: ${filePath}`, {
      details: { filePath, cause: err instanceof Error ? err.message : String(err) },
    });
  }
}

export function writeJsonAtomic(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpFile = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpFile, filePath);
}

export function loadStoredConfig(paths) {
  const stored = readJsonIfExists(paths.configFile, {});
  return stored && typeof stored === 'object' ? stored : {};
}

export function loadConfig(paths) {
  const stored = loadStoredConfig(paths);
  return {
    apiKey: process.env.WEREAD_API_KEY || stored.apiKey || '',
    skillVersion: process.env.WEREAD_SKILL_VERSION || stored.skillVersion || DEFAULT_SKILL_VERSION,
    userAgent: process.env.WEREAD_USER_AGENT || stored.userAgent || DEFAULT_UA,
    browserExecutable: process.env.WEREAD_BROWSER_EXE || stored.browserExecutable || '',
    clientVid: process.env.WEREAD_CLIENT_VID || stored.clientVid || '',
    clientSkey: process.env.WEREAD_CLIENT_SKEY || stored.clientSkey || '',
    clientVersion: process.env.WEREAD_CLIENT_V || stored.clientVersion || DEFAULT_CLIENT_V,
    clientUserAgent: process.env.WEREAD_CLIENT_UA || stored.clientUserAgent || DEFAULT_CLIENT_UA,
  };
}

export function saveConfig(paths, patch) {
  const current = loadStoredConfig(paths);
  const next = { ...current, ...patch };
  writeJsonAtomic(paths.configFile, next);
  return next;
}

export function createConfigStore(paths) {
  return {
    paths,
    get() {
      return loadConfig(paths);
    },
    getStored() {
      return loadStoredConfig(paths);
    },
    update(patch) {
      return saveConfig(paths, patch);
    },
  };
}

function getBrowserCandidates(platform = process.platform) {
  if (platform === 'win32') {
    const programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
    const localAppData = process.env.LOCALAPPDATA || '';
    return [
      path.join(programFilesX86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(programFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(programFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(programFilesX86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      localAppData ? path.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe') : '',
      localAppData ? path.join(localAppData, 'Microsoft', 'Edge', 'Application', 'msedge.exe') : '',
    ].filter(Boolean);
  }
  if (platform === 'darwin') {
    return [
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
    ];
  }
  return [
    '/usr/bin/microsoft-edge',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ];
}

export function detectBrowserExecutable(explicitPath = '') {
  const candidates = [];
  if (explicitPath) candidates.push(explicitPath);
  if (process.env.WEREAD_BROWSER_EXE) candidates.push(process.env.WEREAD_BROWSER_EXE);
  candidates.push(...getBrowserCandidates());
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}
