/**
 * LimpaSites v1.0 — Background Service Worker (Manifest V3 / ES Module)
 * Gerencia menu de contexto, atalho global (Alt+Shift+L), auto-limpeza ao fechar aba
 * (com storage.session + alarms fallback + cancelamento ao reabrir), badge, notificações
 * e roteamento de mensagens entre popup e engine de limpeza/inspeção.
 */

import { PRESETS } from "../core/constants.js";
import { cleanSite, clearExtensionPermissionOverrides } from "../core/cleaner.js";
import { hostnameMatchesTarget, isSupportedUrl, parseTabTarget } from "../core/domain.js";
import {
  deleteBatchItems,
  deleteSingleItem,
  exportCookiesJson,
  importCookiesJson,
  inspectDetailedItems,
  inspectSiteSummary,
  saveSingleItem
} from "../core/inspector.js";
import { getSettings, isSiteAutoCleanListed, isSiteProtected } from "../core/settings.js";

const MENU_ROOT = "limpasites-root";
const MENU_CLEAN_ALL = "limpasites-clean-all";
const MENU_CLEAN_COOKIES = "limpasites-clean-cookies";

const SESSION_TAB_CACHE_KEY = "limpasites_tab_cache";
const SESSION_PENDING_KEY = "limpasites_pending_autoclean";
const ALARM_PREFIX = "autoclean:";

let badgeClearTimer = null;
const memoryTabCache = new Map();
const memoryPendingTimers = new Map();
let memoryPendingJobs = {};

/* ── Helpers de armazenamento de sessão (com fallback em memória) ── */
async function readSessionKey(key, fallback) {
  if (!chrome.storage?.session?.get) return fallback;
  try {
    const res = await chrome.storage.session.get(key);
    return res?.[key] ?? fallback;
  } catch {
    return fallback;
  }
}

async function writeSessionKey(key, value) {
  if (!chrome.storage?.session?.set) return;
  try {
    await chrome.storage.session.set({ [key]: value });
  } catch {
    // fallback silencioso em memória
  }
}

async function cacheTabUrl(tabId, url) {
  if (tabId == null) return;
  const parsed = parseTabTarget(url || "");
  const cache = await readSessionKey(SESSION_TAB_CACHE_KEY, Object.fromEntries(memoryTabCache));

  if (!parsed.supported) {
    memoryTabCache.delete(tabId);
    delete cache[tabId];
  } else {
    const entry = {
      url: parsed.url,
      hostname: parsed.hostname,
      baseDomain: parsed.baseDomain
    };
    memoryTabCache.set(tabId, entry);
    cache[tabId] = entry;
    await cancelPendingForUrl(parsed.hostname, parsed.baseDomain);
  }

  await writeSessionKey(SESSION_TAB_CACHE_KEY, cache);
}

async function popCachedTab(tabId) {
  const cache = await readSessionKey(SESSION_TAB_CACHE_KEY, Object.fromEntries(memoryTabCache));
  const entry = cache[tabId] || memoryTabCache.get(tabId) || null;
  memoryTabCache.delete(tabId);
  delete cache[tabId];
  await writeSessionKey(SESSION_TAB_CACHE_KEY, cache);
  return entry;
}

async function seedTabCache() {
  if (!chrome.tabs?.query) return;
  try {
    const tabs = await chrome.tabs.query({});
    const cache = {};
    memoryTabCache.clear();
    for (const tab of tabs) {
      if (tab.id == null || !isSupportedUrl(tab.url)) continue;
      const parsed = parseTabTarget(tab.url);
      if (!parsed.supported) continue;
      const entry = {
        url: parsed.url,
        hostname: parsed.hostname,
        baseDomain: parsed.baseDomain
      };
      memoryTabCache.set(tab.id, entry);
      cache[tab.id] = entry;
    }
    await writeSessionKey(SESSION_TAB_CACHE_KEY, cache);
  } catch {
    // ignora falha no seed
  }
}

/* ── Auto-limpeza ao fechar aba (estilo Cookie AutoDelete) ── */
async function hasOpenTabForSite(hostname, baseDomain, includeSubdomains) {
  try {
    const tabs = await chrome.tabs.query({});
    return tabs.some((tab) => {
      if (!isSupportedUrl(tab.url)) return false;
      try {
        const host = new URL(tab.url).hostname;
        return hostnameMatchesTarget(host, hostname, baseDomain, includeSubdomains);
      } catch {
        return false;
      }
    });
  } catch {
    return false;
  }
}

async function cancelPendingForUrl(hostname, baseDomain) {
  const pending = await readSessionKey(SESSION_PENDING_KEY, { ...memoryPendingJobs });
  let changed = false;

  for (const [scopeKey, job] of Object.entries(pending)) {
    if (!job) continue;
    const matches =
      hostnameMatchesTarget(hostname, job.hostname, job.baseDomain, job.includeSubdomains) ||
      hostnameMatchesTarget(hostname, scopeKey, scopeKey, job.includeSubdomains);
    if (!matches) continue;

    const timer = memoryPendingTimers.get(scopeKey);
    if (timer) {
      clearTimeout(timer);
      memoryPendingTimers.delete(scopeKey);
    }
    if (chrome.alarms?.clear) {
      chrome.alarms.clear(`${ALARM_PREFIX}${scopeKey}`).catch(() => {});
    }
    delete pending[scopeKey];
    changed = true;
  }

  if (changed) {
    memoryPendingJobs = pending;
    await writeSessionKey(SESSION_PENDING_KEY, pending);
  }
}

async function runPendingAutoClean(scopeKey) {
  const timer = memoryPendingTimers.get(scopeKey);
  if (timer) {
    clearTimeout(timer);
    memoryPendingTimers.delete(scopeKey);
  }
  if (chrome.alarms?.clear) {
    chrome.alarms.clear(`${ALARM_PREFIX}${scopeKey}`).catch(() => {});
  }

  const pending = await readSessionKey(SESSION_PENDING_KEY, { ...memoryPendingJobs });
  const job = pending[scopeKey];
  if (!job) return;

  delete pending[scopeKey];
  memoryPendingJobs = pending;
  await writeSessionKey(SESSION_PENDING_KEY, pending);

  const settings = await getSettings();
  if (settings.autoCleanMode === "off") return;
  if (isSiteProtected(job.hostname, job.baseDomain, settings.whitelist)) return;
  if (
    settings.autoCleanMode === "list" &&
    !isSiteAutoCleanListed(job.hostname, job.baseDomain, settings.autoCleanDomains)
  ) {
    return;
  }

  const stillOpen = await hasOpenTabForSite(job.hostname, job.baseDomain, settings.includeSubdomains);
  if (stillOpen) return;

  const presetKey = settings.autoCleanPreset || "cookies";
  const categories = PRESETS[presetKey]?.categories || PRESETS.cookies.categories;

  const outcome = await cleanSite({
    tab: { id: null, url: job.url },
    categories,
    includeSubdomains: settings.includeSubdomains,
    allMatchingTabs: false
  });

  notifyOutcome(outcome, settings);
}

async function scheduleAutoClean(entry) {
  if (!entry?.url || !entry?.hostname) return;
  const settings = await getSettings();
  if (settings.autoCleanMode === "off") return;
  if (isSiteProtected(entry.hostname, entry.baseDomain, settings.whitelist)) return;
  if (
    settings.autoCleanMode === "list" &&
    !isSiteAutoCleanListed(entry.hostname, entry.baseDomain, settings.autoCleanDomains)
  ) {
    return;
  }

  const stillOpen = await hasOpenTabForSite(entry.hostname, entry.baseDomain, settings.includeSubdomains);
  if (stillOpen) return;

  const scopeKey = settings.includeSubdomains ? entry.baseDomain : entry.hostname;
  const pending = await readSessionKey(SESSION_PENDING_KEY, { ...memoryPendingJobs });
  pending[scopeKey] = {
    url: entry.url,
    hostname: entry.hostname,
    baseDomain: entry.baseDomain,
    includeSubdomains: settings.includeSubdomains,
    scheduledAt: Date.now()
  };
  memoryPendingJobs = pending;
  await writeSessionKey(SESSION_PENDING_KEY, pending);

  const delaySec = Math.max(0, Number(settings.autoCleanDelaySec) || 0);
  if (delaySec === 0) {
    await runPendingAutoClean(scopeKey);
    return;
  }

  // Timer rápido para atrasos < 1 min
  const prevTimer = memoryPendingTimers.get(scopeKey);
  if (prevTimer) clearTimeout(prevTimer);
  const timer = setTimeout(() => {
    runPendingAutoClean(scopeKey).catch(() => {});
  }, delaySec * 1000);
  memoryPendingTimers.set(scopeKey, timer);

  // Alarme de segurança caso o service worker adormeça antes do setTimeout
  if (chrome.alarms?.create) {
    try {
      chrome.alarms.create(`${ALARM_PREFIX}${scopeKey}`, {
        delayInMinutes: Math.max(delaySec / 60, 0.5)
      });
    } catch {
      // ignora erro de alarme
    }
  }
}

/* ── Badge e Notificações ── */
function updateBadge(text, color = "#30A46C") {
  if (badgeClearTimer) {
    clearTimeout(badgeClearTimer);
    badgeClearTimer = null;
  }

  try {
    chrome.action.setBadgeText({ text: String(text) });
    chrome.action.setBadgeBackgroundColor({ color });
    if (chrome.action.setBadgeTextColor) {
      chrome.action.setBadgeTextColor({ color: "#FFFFFF" });
    }
    badgeClearTimer = setTimeout(() => {
      chrome.action.setBadgeText({ text: "" });
      badgeClearTimer = null;
    }, 3000);
  } catch {
    // ignora ambientes sem action badge
  }
}

function sendNotification(title, message) {
  const notificationId = `limpasites-${Date.now()}`;
  try {
    chrome.notifications.create(notificationId, {
      type: "basic",
      iconUrl: chrome.runtime.getURL("assets/icons/icon128.png"),
      title,
      message,
      priority: 0
    });
    setTimeout(() => {
      chrome.notifications.clear(notificationId);
    }, 4000);
  } catch {
    // ignora se notificações estiverem bloqueadas
  }
}

function setupContextMenus() {
  if (!chrome.contextMenus?.create) return;
  try {
    chrome.contextMenus.removeAll(() => {
      chrome.contextMenus.create({
        id: MENU_ROOT,
        title: "LimpaSites",
        contexts: ["page", "frame"],
        documentUrlPatterns: ["http://*/*", "https://*/*"]
      });
      chrome.contextMenus.create({
        id: MENU_CLEAN_ALL,
        parentId: MENU_ROOT,
        title: "Limpar tudo deste site",
        contexts: ["page", "frame"],
        documentUrlPatterns: ["http://*/*", "https://*/*"]
      });
      chrome.contextMenus.create({
        id: MENU_CLEAN_COOKIES,
        parentId: MENU_ROOT,
        title: "Limpar só cookies (rápido)",
        contexts: ["page", "frame"],
        documentUrlPatterns: ["http://*/*", "https://*/*"]
      });
    });
  } catch {
    // ignora erro de menu duplicado
  }
}

function notifyOutcome(outcome, settings, { forceProtectedNotify = false } = {}) {
  if (outcome.blocked === "PROTECTED") {
    if (settings.showBadge) updateBadge("!", "#E5A00D");
    if (settings.showNotification || forceProtectedNotify) {
      sendNotification(
        "LimpaSites — Site protegido",
        `${outcome.domain} está na lista de protegidos e não foi limpo.`
      );
    }
    return;
  }

  if (!outcome.success) return;

  if (settings.showBadge) {
    const label = outcome.totalItems > 999 ? "999" : outcome.totalItems > 0 ? String(outcome.totalItems) : "✓";
    updateBadge(label, "#30A46C");
  }

  if (settings.showNotification) {
    const msg =
      outcome.totalItems > 0
        ? `${outcome.totalItems} item(ns) removido(s) de ${outcome.domain} em ${outcome.durationMs} ms.`
        : `Dados locais de ${outcome.domain} limpos em ${outcome.durationMs} ms.`;
    sendNotification("LimpaSites", msg);
  }
}

async function triggerQuickClean(tab, presetOverride = null) {
  let targetTab = tab;
  if (!targetTab) {
    const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
    targetTab = active;
  }
  if (!targetTab?.url) return;

  const settings = await getSettings();
  const presetKey = presetOverride || settings.preset || "all";
  const categories = PRESETS[presetKey]?.categories || PRESETS.all.categories;

  const outcome = await cleanSite({
    tab: targetTab,
    categories,
    includeSubdomains: settings.includeSubdomains,
    allMatchingTabs: settings.allMatchingTabs
  });

  notifyOutcome(outcome, settings, { forceProtectedNotify: true });

  if (outcome.success && settings.autoReload && targetTab.id != null) {
    try {
      await chrome.tabs.reload(targetTab.id, { bypassCache: true });
    } catch {
      // ignora erro de reload
    }
  }
}

async function resolveTabFromMessage(message) {
  if (message?.tab?.id != null && message.tab.url) return message.tab;
  if (message?.tabId != null) {
    try {
      return await chrome.tabs.get(message.tabId);
    } catch {
      return null;
    }
  }
  const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
  return active || null;
}

/* ── Listeners do ciclo de vida ── */
chrome.runtime.onInstalled.addListener(() => {
  setupContextMenus();
  seedTabCache();
});

chrome.runtime.onStartup?.addListener(() => {
  setupContextMenus();
  seedTabCache();
});

chrome.tabs?.onCreated.addListener((tab) => {
  if (tab.id != null && (tab.pendingUrl || tab.url)) {
    cacheTabUrl(tab.id, tab.pendingUrl || tab.url);
  }
});

chrome.tabs?.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.url || (changeInfo.status === "complete" && tab?.url)) {
    cacheTabUrl(tabId, changeInfo.url || tab.url);
  }
});

chrome.tabs?.onRemoved.addListener(async (tabId) => {
  const entry = await popCachedTab(tabId);
  if (entry) {
    scheduleAutoClean(entry).catch(() => {});
  }
});

chrome.alarms?.onAlarm.addListener((alarm) => {
  if (alarm?.name?.startsWith(ALARM_PREFIX)) {
    const scopeKey = alarm.name.slice(ALARM_PREFIX.length);
    runPendingAutoClean(scopeKey).catch(() => {});
  }
});

chrome.contextMenus?.onClicked.addListener((info, tab) => {
  if (info.menuItemId === MENU_CLEAN_ALL) {
    triggerQuickClean(tab, "all");
  } else if (info.menuItemId === MENU_CLEAN_COOKIES) {
    triggerQuickClean(tab, "cookies");
  }
});

chrome.commands?.onCommand.addListener((command) => {
  if (command === "quick-clean-site") {
    triggerQuickClean(null, null);
  }
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  const handle = async () => {
    const tab = await resolveTabFromMessage(message);

    switch (message?.action) {
      case "CLEAN_SITE": {
        const settings = await getSettings();
        const outcome = await cleanSite({
          tab,
          categories: message.categories,
          includeSubdomains:
            typeof message.includeSubdomains === "boolean"
              ? message.includeSubdomains
              : settings.includeSubdomains,
          allMatchingTabs:
            typeof message.allMatchingTabs === "boolean"
              ? message.allMatchingTabs
              : settings.allMatchingTabs,
          force: Boolean(message.force)
        });
        notifyOutcome(outcome, settings);
        return outcome;
      }

      case "INSPECT_SUMMARY":
        return await inspectSiteSummary({
          tab,
          includeSubdomains: Boolean(message.includeSubdomains)
        });

      case "INSPECT_ITEMS":
        return await inspectDetailedItems({
          tab,
          includeSubdomains: Boolean(message.includeSubdomains),
          kind: message.kind || "cookies"
        });

      case "SAVE_SINGLE_ITEM":
        return await saveSingleItem({
          tab,
          item: message.item
        });

      case "EXPORT_COOKIES_JSON":
        return await exportCookiesJson({
          tab,
          includeSubdomains: Boolean(message.includeSubdomains)
        });

      case "IMPORT_COOKIES_JSON":
        return await importCookiesJson({
          tab,
          rawJson: message.rawJson
        });

      case "DELETE_SINGLE_ITEM":
        return await deleteSingleItem({
          tab,
          item: message.item
        });

      case "DELETE_FILTERED_ITEMS":
        return await deleteBatchItems({
          tab,
          items: message.items || []
        });

      case "CLEAR_PERMISSION_OVERRIDES":
        return await clearExtensionPermissionOverrides();

      default:
        return { ok: false, error: "UNKNOWN_ACTION" };
    }
  };

  handle()
    .then((result) => sendResponse(result))
    .catch((err) => {
      console.error("[LimpaSites] Erro no service worker:", err);
      sendResponse({
        success: false,
        ok: false,
        error: err?.message || "INTERNAL_ERROR"
      });
    });

  return true;
});
