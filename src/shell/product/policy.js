'use strict';

const fs = require('fs');
const path = require('path');
const { fileURLToPath } = require('url');

const APP_USER_MODEL_ID = 'com.win7codingagent.desktop';
const PRODUCT_DISPLAY_NAME = 'Win7 Coding Agent';
const APP_ICON_RELATIVE_PATH = path.join('assets', 'app-icon.ico');

function resolveAppIconPath(productRoot = __dirname) {
  const candidate = path.join(productRoot, APP_ICON_RELATIVE_PATH);
  return fs.existsSync(candidate) ? candidate : null;
}

const PRODUCT_WEB_PREFERENCES = Object.freeze({
  nodeIntegration: false,
  contextIsolation: true,
  sandbox: true,
  webSecurity: true,
  allowRunningInsecureContent: false,
  spellcheck: false,
});

function createWindowOptions(preloadPath, options = {}) {
  const iconPath = Object.prototype.hasOwnProperty.call(options, 'icon')
    ? options.icon
    : resolveAppIconPath();
  return {
    width: 1120,
    height: 760,
    minWidth: 860,
    minHeight: 620,
    show: false,
    ...(iconPath ? { icon: iconPath } : {}),
    backgroundColor: '#10151d',
    autoHideMenuBar: true,
    webPreferences: Object.assign({}, PRODUCT_WEB_PREFERENCES, {
      preload: preloadPath,
    }),
  };
}

function isPathInside(candidatePath, rootPath) {
  const relative = path.relative(path.resolve(rootPath), path.resolve(candidatePath));
  return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
}

function isTrustedLocalUrl(targetUrl, rendererRoot) {
  try {
    const parsed = new URL(targetUrl);
    if (parsed.protocol !== 'file:' || parsed.username || parsed.password || parsed.host) {
      return false;
    }
    return isPathInside(fileURLToPath(parsed), rendererRoot);
  } catch (_error) {
    return false;
  }
}

module.exports = {
  APP_USER_MODEL_ID,
  PRODUCT_DISPLAY_NAME,
  PRODUCT_WEB_PREFERENCES,
  createWindowOptions,
  isPathInside,
  isTrustedLocalUrl,
  resolveAppIconPath,
};
