/**
 * Persistência de configurações e whitelist em chrome.storage.local.
 */

import {
  CATEGORY_IDS,
  DEFAULT_SETTINGS,
  STORAGE_KEY_SETTINGS,
  createDefaultCategoriesMap
} from "./constants.js";
import { getBaseDomain, normalizeHostname } from "./domain.js";

function sanitizeDomainList(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  for (const item of list) {
    const clean = normalizeHostname(item);
    if (clean) seen.add(clean);
  }
  return Array.from(seen).sort();
}

function mergeSettings(raw = {}) {
  const baseCategories = createDefaultCategoriesMap(true);
  const rawCategories = raw && typeof raw.selectedCategories === "object" && raw.selectedCategories
    ? raw.selectedCategories
    : {};

  for (const id of CATEGORY_IDS) {
    if (typeof rawCategories[id] === "boolean") {
      baseCategories[id] = rawCategories[id];
    }
  }

  const validModes = new Set(["simples", "avancado"]);
  const validPresets = new Set(["all", "cookies", "sessionCache"]);
  const validAutoCleanModes = new Set(["off", "list", "all"]);
  const validDelays = new Set([0, 15, 30, 60]);

  return {
    ...DEFAULT_SETTINGS,
    mode: validModes.has(raw.mode) ? raw.mode : DEFAULT_SETTINGS.mode,
    preset: validPresets.has(raw.preset) ? raw.preset : DEFAULT_SETTINGS.preset,
    selectedCategories: baseCategories,
    includeSubdomains:
      typeof raw.includeSubdomains === "boolean"
        ? raw.includeSubdomains
        : DEFAULT_SETTINGS.includeSubdomains,
    allMatchingTabs:
      typeof raw.allMatchingTabs === "boolean"
        ? raw.allMatchingTabs
        : DEFAULT_SETTINGS.allMatchingTabs,
    autoReload:
      typeof raw.autoReload === "boolean"
        ? raw.autoReload
        : DEFAULT_SETTINGS.autoReload,
    confirmBeforeClean:
      typeof raw.confirmBeforeClean === "boolean"
        ? raw.confirmBeforeClean
        : DEFAULT_SETTINGS.confirmBeforeClean,
    showNotification:
      typeof raw.showNotification === "boolean"
        ? raw.showNotification
        : DEFAULT_SETTINGS.showNotification,
    showBadge:
      typeof raw.showBadge === "boolean"
        ? raw.showBadge
        : DEFAULT_SETTINGS.showBadge,
    whitelist: sanitizeDomainList(raw.whitelist),
    autoCleanMode: validAutoCleanModes.has(raw.autoCleanMode)
      ? raw.autoCleanMode
      : DEFAULT_SETTINGS.autoCleanMode,
    autoCleanDelaySec: validDelays.has(Number(raw.autoCleanDelaySec))
      ? Number(raw.autoCleanDelaySec)
      : DEFAULT_SETTINGS.autoCleanDelaySec,
    autoCleanPreset: validPresets.has(raw.autoCleanPreset)
      ? raw.autoCleanPreset
      : DEFAULT_SETTINGS.autoCleanPreset,
    autoCleanDomains: sanitizeDomainList(raw.autoCleanDomains)
  };
}

export async function getSettings() {
  try {
    const stored = await chrome.storage.local.get(STORAGE_KEY_SETTINGS);
    return mergeSettings(stored?.[STORAGE_KEY_SETTINGS] || {});
  } catch {
    return mergeSettings({});
  }
}

export async function saveSettings(partial = {}) {
  const current = await getSettings();
  const next = mergeSettings({
    ...current,
    ...partial,
    selectedCategories: partial.selectedCategories
      ? { ...current.selectedCategories, ...partial.selectedCategories }
      : current.selectedCategories,
    whitelist: partial.whitelist !== undefined ? partial.whitelist : current.whitelist,
    autoCleanDomains:
      partial.autoCleanDomains !== undefined ? partial.autoCleanDomains : current.autoCleanDomains
  });

  await chrome.storage.local.set({ [STORAGE_KEY_SETTINGS]: next });
  return next;
}

function domainMatchesList(hostname, baseDomain, list = []) {
  const host = normalizeHostname(hostname);
  const base = normalizeHostname(baseDomain || getBaseDomain(host));
  if (!host && !base) return false;

  return list.some((entry) => {
    const rule = normalizeHostname(entry);
    if (!rule) return false;
    return host === rule || base === rule || (host && host.endsWith("." + rule));
  });
}

export function isSiteProtected(hostname, baseDomain, whitelist = []) {
  return domainMatchesList(hostname, baseDomain, whitelist);
}

export function isSiteAutoCleanListed(hostname, baseDomain, autoCleanDomains = []) {
  return domainMatchesList(hostname, baseDomain, autoCleanDomains);
}

export async function toggleProtectedSite(siteKey) {
  const clean = normalizeHostname(siteKey);
  if (!clean) {
    const settings = await getSettings();
    return { protected: false, settings };
  }

  const current = await getSettings();
  const exists = current.whitelist.includes(clean);
  const whitelist = exists
    ? current.whitelist.filter((item) => item !== clean)
    : [...current.whitelist, clean];

  const settings = await saveSettings({ whitelist });
  return { protected: !exists, settings };
}

export async function toggleAutoCleanDomain(siteKey) {
  const clean = normalizeHostname(siteKey);
  if (!clean) {
    const settings = await getSettings();
    return { listed: false, settings };
  }

  const current = await getSettings();
  const exists = current.autoCleanDomains.includes(clean);
  const autoCleanDomains = exists
    ? current.autoCleanDomains.filter((item) => item !== clean)
    : [...current.autoCleanDomains, clean];

  const patch = { autoCleanDomains };
  if (!exists && current.autoCleanMode === "off") {
    patch.autoCleanMode = "list";
  }

  const settings = await saveSettings(patch);
  return { listed: !exists, settings };
}
