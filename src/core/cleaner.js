/**
 * Engine unificada de limpeza profunda do LimpaSites v1.0.
 * Remove dados por domínio/subdomínio em 10 camadas (cookies incluindo CHIPS,
 * browsingData, limpeza in-page, histórico, downloads e permissões do site).
 */

import { CATEGORY_IDS, CATEGORY_MAP, IDB_DELETE_TIMEOUT_MS, SITE_PERMISSION_TYPES } from "./constants.js";
import {
  buildCookieUrl,
  canExpandSubdomains,
  collectTargetOrigins,
  cookieDedupKey,
  hostnameMatchesTarget,
  isIpOrLocalhost,
  isSupportedUrl,
  normalizeHostname,
  parseTabTarget
} from "./domain.js";
import { getSettings, isSiteProtected } from "./settings.js";

/**
 * Descobre o cookieStoreId da aba (essencial para janelas anônimas/Incognito).
 */
export async function resolveCookieStoreId(tabId) {
  if (tabId == null || !chrome.cookies?.getAllCookieStores) return undefined;
  try {
    const stores = await chrome.cookies.getAllCookieStores();
    const match = stores.find((store) => Array.isArray(store.tabIds) && store.tabIds.includes(tabId));
    return match?.id;
  } catch {
    return undefined;
  }
}

/**
 * Busca cookies incluindo particionados (CHIPS) quando suportado pela versão do Chromium.
 */
export async function safeGetAllCookies(filter) {
  try {
    return await chrome.cookies.getAll({ ...filter, partitionKey: {} });
  } catch {
    return await chrome.cookies.getAll(filter);
  }
}

/**
 * Coleta e deduplica todos os cookies do site alvo (hostname, baseDomain, url e CHIPS).
 */
export async function querySiteCookies({ url, hostname, baseDomain, includeSubdomains = true, storeId }) {
  const baseFilter = storeId ? { storeId } : {};
  const queries = [
    safeGetAllCookies({ ...baseFilter, url }),
    safeGetAllCookies({ ...baseFilter, domain: hostname }),
    safeGetAllCookies({ ...baseFilter, domain: "." + hostname })
  ];

  if (includeSubdomains && !isIpOrLocalhost(hostname) && baseDomain && baseDomain !== hostname) {
    queries.push(safeGetAllCookies({ ...baseFilter, domain: baseDomain }));
    queries.push(safeGetAllCookies({ ...baseFilter, domain: "." + baseDomain }));
  }

  const settled = await Promise.allSettled(queries);
  const uniqueMap = new Map();

  for (const res of settled) {
    if (res.status !== "fulfilled" || !Array.isArray(res.value)) continue;
    for (const cookie of res.value) {
      if (!hostnameMatchesTarget(cookie.domain, hostname, baseDomain, includeSubdomains)) {
        continue;
      }
      const key = cookieDedupKey(cookie);
      if (!uniqueMap.has(key)) {
        uniqueMap.set(key, cookie);
      }
    }
  }

  return Array.from(uniqueMap.values());
}

/**
 * Remove em paralelo uma lista de cookies preservando storeId e partitionKey.
 */
export async function removeCookiesList(cookies) {
  const hosts = new Set();
  if (!Array.isArray(cookies) || cookies.length === 0) {
    return { found: 0, removed: 0, failed: 0, hosts: [] };
  }

  const tasks = cookies.map((cookie) => {
    const cleanDomain = normalizeHostname(cookie.domain || "");
    if (cleanDomain) hosts.add(cleanDomain);

    const details = {
      url: buildCookieUrl(cookie),
      name: cookie.name
    };
    if (cookie.storeId) details.storeId = cookie.storeId;
    if (cookie.partitionKey) details.partitionKey = cookie.partitionKey;

    return chrome.cookies.remove(details);
  });

  const settled = await Promise.allSettled(tasks);
  let removed = 0;
  let failed = 0;

  for (const res of settled) {
    if (res.status === "fulfilled" && res.value !== null && res.value !== undefined) {
      removed++;
    } else {
      failed++;
    }
  }

  return {
    found: cookies.length,
    removed,
    failed,
    hosts: Array.from(hosts)
  };
}

/**
 * Encontra todas as abas correspondentes ao escopo do site.
 */
export async function findMatchingTabs(target, { includeSubdomains = true, allMatchingTabs = true, activeTabId }) {
  if (!allMatchingTabs) {
    return activeTabId != null ? [activeTabId] : [];
  }

  try {
    const tabs = await chrome.tabs.query({});
    const matched = [];
    for (const tab of tabs) {
      if (tab.id == null || !isSupportedUrl(tab.url)) continue;
      const tabHost = new URL(tab.url).hostname;
      if (hostnameMatchesTarget(tabHost, target.hostname, target.baseDomain, includeSubdomains)) {
        matched.push(tab.id);
      }
    }
    if (activeTabId != null && !matched.includes(activeTabId)) {
      matched.unshift(activeTabId);
    }
    return matched;
  } catch {
    return activeTabId != null ? [activeTabId] : [];
  }
}

/**
 * Função injetada no contexto das páginas/frames alvo.
 * 100% autocontida (não referencia escopo externo) e protegida contra cross-origin iframes.
 */
async function inPageCleanupScript(targetHostname, baseDomain, includeSubdomains, flags, idbTimeoutMs) {
  const norm = (h) => (h || "").trim().toLowerCase().replace(/^\.+/, "").replace(/\.+$/, "");
  const curHost = norm(window.location.hostname);
  const tgt = norm(targetHostname);
  const base = norm(baseDomain);

  const isLocal =
    tgt === "localhost" ||
    tgt.endsWith(".localhost") ||
    /^\d{1,3}(\.\d{1,3}){3}$/.test(tgt) ||
    tgt.includes(":");

  const matches =
    !includeSubdomains || isLocal
      ? curHost === tgt
      : curHost === base || curHost.endsWith("." + base);

  // Nunca tocar em iframes de terceiros (ex: Stripe, Google, YouTube)
  if (!matches) {
    return { skipped: true };
  }

  const out = {
    skipped: false,
    host: curHost,
    sessionStorage: 0,
    localStorage: 0,
    indexedDB: 0,
    cache: 0,
    serviceWorkers: 0,
    fileSystems: 0
  };

  if (flags.sessionStorage) {
    try {
      out.sessionStorage = window.sessionStorage.length;
      window.sessionStorage.clear();
    } catch {
      // storage bloqueado por política
    }
  }

  if (flags.localStorage) {
    try {
      out.localStorage = window.localStorage.length;
      window.localStorage.clear();
    } catch {
      // storage bloqueado por política
    }
  }

  if (flags.indexedDB) {
    try {
      if (window.indexedDB && typeof window.indexedDB.databases === "function") {
        const dbs = await window.indexedDB.databases();
        const valid = (dbs || []).filter((db) => db && db.name);
        out.indexedDB = valid.length;
        await Promise.all(
          valid.map(
            (db) =>
              new Promise((resolve) => {
                let done = false;
                const finish = () => {
                  if (!done) {
                    done = true;
                    resolve();
                  }
                };
                const timer = setTimeout(finish, idbTimeoutMs || 800);
                try {
                  const req = window.indexedDB.deleteDatabase(db.name);
                  req.onsuccess = () => {
                    clearTimeout(timer);
                    finish();
                  };
                  req.onerror = () => {
                    clearTimeout(timer);
                    finish();
                  };
                  req.onblocked = () => {
                    clearTimeout(timer);
                    finish();
                  };
                } catch {
                  clearTimeout(timer);
                  finish();
                }
              })
          )
        );
      }
    } catch {
      // ignora erro de IndexedDB
    }
  }

  if (flags.cache) {
    try {
      if ("caches" in window && typeof window.caches.keys === "function") {
        const keys = await window.caches.keys();
        out.cache = keys.length;
        await Promise.all(keys.map((key) => window.caches.delete(key)));
      }
    } catch {
      // ignora erro de Cache Storage
    }
  }

  if (flags.serviceWorkers) {
    try {
      if ("serviceWorker" in navigator && typeof navigator.serviceWorker.getRegistrations === "function") {
        const regs = await navigator.serviceWorker.getRegistrations();
        out.serviceWorkers = regs.length;
        await Promise.all(regs.map((reg) => reg.unregister()));
      }
    } catch {
      // ignora erro de Service Workers
    }
  }

  if (flags.fileSystems) {
    try {
      if (navigator.storage && typeof navigator.storage.getDirectory === "function") {
        const rootDir = await navigator.storage.getDirectory();
        const names = [];
        for await (const [name] of rootDir.entries()) {
          names.push(name);
        }
        out.fileSystems = names.length;
        await Promise.all(names.map((name) => rootDir.removeEntry(name, { recursive: true })));
      }
    } catch {
      // OPFS indisponível ou restrito
    }
  }

  return out;
}

/**
 * Executa limpeza in-page em todas as abas/frames compatíveis do site.
 */
export async function runInPageCleanup(tabIds, { target, includeSubdomains, flags }) {
  const aggregate = {
    available: false,
    hosts: [],
    sessionStorage: 0,
    localStorage: 0,
    indexedDB: 0,
    cache: 0,
    serviceWorkers: 0,
    fileSystems: 0
  };

  if (!tabIds.length || !chrome.scripting?.executeScript) return aggregate;
  const anyFlag = Object.values(flags).some(Boolean);
  if (!anyFlag) return aggregate;

  const hosts = new Set();
  const tasks = tabIds.map((tabId) =>
    chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: inPageCleanupScript,
      args: [target.hostname, target.baseDomain, includeSubdomains, flags, IDB_DELETE_TIMEOUT_MS]
    })
  );

  const settled = await Promise.allSettled(tasks);
  for (const res of settled) {
    if (res.status !== "fulfilled" || !Array.isArray(res.value)) continue;
    for (const frame of res.value) {
      const data = frame?.result;
      if (!data || data.skipped) continue;
      aggregate.available = true;
      if (data.host) hosts.add(data.host);
      aggregate.sessionStorage += data.sessionStorage || 0;
      aggregate.localStorage += data.localStorage || 0;
      aggregate.indexedDB += data.indexedDB || 0;
      aggregate.cache += data.cache || 0;
      aggregate.serviceWorkers += data.serviceWorkers || 0;
      aggregate.fileSystems += data.fileSystems || 0;
    }
  }

  aggregate.hosts = Array.from(hosts);
  return aggregate;
}

/**
 * Executa chrome.browsingData.remove({ origins }) isolado por categoria, com fallbacks seguros.
 */
export async function removeBrowsingDataSafe(origins, category) {
  if (!origins?.length || !chrome.browsingData?.remove) {
    return { ok: false, skipped: true };
  }

  const removeSet = (dataToRemove) => chrome.browsingData.remove({ origins }, dataToRemove);

  try {
    switch (category) {
      case "cookies":
        await removeSet({ cookies: true });
        return { ok: true };
      case "localStorage":
        await removeSet({ localStorage: true });
        return { ok: true };
      case "indexedDB":
        await removeSet({ indexedDB: true });
        return { ok: true };
      case "cache":
        try {
          await removeSet({ cacheStorage: true, cache: true });
          return { ok: true };
        } catch {
          await removeSet({ cacheStorage: true });
          return { ok: true, fallback: true };
        }
      case "serviceWorkers":
        await removeSet({ serviceWorkers: true });
        return { ok: true };
      case "fileSystems":
        try {
          await removeSet({ fileSystems: true, webSQL: true });
          return { ok: true };
        } catch {
          await removeSet({ fileSystems: true });
          return { ok: true, fallback: true };
        }
      default:
        return { ok: false, skipped: true };
    }
  } catch (err) {
    return { ok: false, error: err?.message || "Erro desconhecido" };
  }
}

/**
 * Remove histórico do navegador estritamente para o domínio/subdomínio alvo.
 */
export async function removeSiteHistory({ hostname, baseDomain, includeSubdomains = true }) {
  if (!chrome.history?.search || !chrome.history?.deleteUrl) {
    return { found: 0, removed: 0, unsupported: true };
  }

  const searchText = includeSubdomains && !isIpOrLocalhost(hostname) ? baseDomain : hostname;
  const items = await chrome.history.search({
    text: searchText,
    startTime: 0,
    maxResults: 10000
  });

  const matchingUrls = [];
  const seen = new Set();

  for (const item of items || []) {
    if (!item?.url || seen.has(item.url) || !isSupportedUrl(item.url)) continue;
    try {
      const host = new URL(item.url).hostname;
      if (hostnameMatchesTarget(host, hostname, baseDomain, includeSubdomains)) {
        seen.add(item.url);
        matchingUrls.push(item.url);
      }
    } catch {
      // ignora URL malformada
    }
  }

  let removed = 0;
  const BATCH_SIZE = 50;
  for (let i = 0; i < matchingUrls.length; i += BATCH_SIZE) {
    const batch = matchingUrls.slice(i, i + BATCH_SIZE);
    const settled = await Promise.allSettled(
      batch.map((url) => chrome.history.deleteUrl({ url }))
    );
    for (const res of settled) {
      if (res.status === "fulfilled") removed++;
    }
  }

  return { found: matchingUrls.length, removed };
}

/**
 * Remove apenas registros do histórico de downloads do domínio/subdomínio alvo.
 * NUNCA apaga arquivos do disco do usuário (usa erase, nunca removeFile).
 */
export async function removeSiteDownloads({ hostname, baseDomain, includeSubdomains = true }) {
  if (!chrome.downloads?.search || !chrome.downloads?.erase) {
    return { found: 0, removed: 0, unsupported: true };
  }

  const items = await chrome.downloads.search({});
  const matchedIds = [];

  for (const item of items || []) {
    if (!item || item.id == null) continue;
    const candidateUrls = [item.url, item.finalUrl, item.referrer].filter(Boolean);
    const belongs = candidateUrls.some((u) => {
      if (!isSupportedUrl(u)) return false;
      try {
        const host = new URL(u).hostname;
        return hostnameMatchesTarget(host, hostname, baseDomain, includeSubdomains);
      } catch {
        return false;
      }
    });
    if (belongs) {
      matchedIds.push(item.id);
    }
  }

  let removed = 0;
  const BATCH_SIZE = 50;
  for (let i = 0; i < matchedIds.length; i += BATCH_SIZE) {
    const batch = matchedIds.slice(i, i + BATCH_SIZE);
    const settled = await Promise.allSettled(
      batch.map((id) => chrome.downloads.erase({ id }))
    );
    for (const res of settled) {
      if (res.status === "fulfilled") removed++;
    }
  }

  return { found: matchedIds.length, removed };
}

/**
 * Conta quantas permissões de site diferem do padrão para o origin informado.
 */
export async function inspectCustomSitePermissions({ origin }) {
  if (!origin || !chrome.contentSettings) {
    return { customCount: 0, checkedTypes: 0, unsupported: true };
  }

  let customCount = 0;
  let checkedTypes = 0;
  const primaryUrl = origin.endsWith("/") ? origin : `${origin}/`;

  for (const perm of SITE_PERMISSION_TYPES) {
    const api = chrome.contentSettings[perm.key];
    if (!api || typeof api.get !== "function") continue;
    checkedTypes++;
    try {
      const details = await api.get({ primaryUrl });
      if (details?.setting && details.setting !== perm.defaultSetting) {
        customCount++;
      }
    } catch {
      // tipo não suportado nesta versão/navegador
    }
  }

  return { customCount, checkedTypes };
}

/**
 * Restaura permissões personalizadas do site para o padrão do navegador usando
 * exclusivamente set() por pattern — NUNCA chama clear({}) durante limpeza por site.
 */
export async function resetSitePermissions({ origin, hostname, baseDomain, includeSubdomains = true }) {
  if (!origin || !chrome.contentSettings) {
    return { resetCount: 0, checkedTypes: 0, unsupported: true };
  }

  const primaryUrl = origin.endsWith("/") ? origin : `${origin}/`;
  const patterns = [`${origin}/*`];

  if (includeSubdomains && canExpandSubdomains(hostname) && baseDomain) {
    try {
      const protocol = new URL(origin).protocol;
      patterns.push(`${protocol}//*.${baseDomain}/*`);
    } catch {
      // ignora origin inválido
    }
  }

  let resetCount = 0;
  let checkedTypes = 0;

  for (const perm of SITE_PERMISSION_TYPES) {
    const api = chrome.contentSettings[perm.key];
    if (!api || typeof api.get !== "function" || typeof api.set !== "function") continue;
    checkedTypes++;

    try {
      const details = await api.get({ primaryUrl });
      if (!details?.setting || details.setting === perm.defaultSetting) continue;

      let anySet = false;
      for (const primaryPattern of patterns) {
        try {
          await api.set({ primaryPattern, setting: perm.defaultSetting });
          anySet = true;
        } catch {
          // pattern específico rejeitado pelo Chromium
        }
      }
      if (anySet) resetCount++;
    } catch {
      // ignora permissão indisponível
    }
  }

  return { resetCount, checkedTypes };
}

/**
 * Remove TODOS os overrides de contentSettings criados por esta extensão.
 * Deve ser chamada apenas por ação explícita de manutenção nas Opções.
 */
export async function clearExtensionPermissionOverrides() {
  if (!chrome.contentSettings) return { ok: false, clearedTypes: 0 };
  let clearedTypes = 0;
  for (const perm of SITE_PERMISSION_TYPES) {
    const api = chrome.contentSettings[perm.key];
    if (!api || typeof api.clear !== "function") continue;
    try {
      await api.clear({});
      clearedTypes++;
    } catch {
      // ignora erro isolado
    }
  }
  return { ok: true, clearedTypes };
}

/**
 * Normaliza a seleção de categorias aceitando array de IDs ou objeto booleano.
 */
function normalizeCategories(categories) {
  const active = new Set();
  if (Array.isArray(categories)) {
    for (const id of categories) {
      if (CATEGORY_IDS.includes(id)) active.add(id);
    }
  } else if (categories && typeof categories === "object") {
    for (const id of CATEGORY_IDS) {
      if (categories[id]) active.add(id);
    }
  }
  return active;
}

function nowMs() {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

/**
 * Executa a limpeza completa ou seletiva do site da aba informada.
 * Suporta tanto abas abertas quanto abas recém-fechadas (tab.id == null).
 */
export async function cleanSite({
  tab,
  categories,
  includeSubdomains = true,
  allMatchingTabs = true,
  force = false
}) {
  const start = nowMs();
  const target = parseTabTarget(tab?.url || "");

  if (!target.supported) {
    return {
      success: false,
      blocked: "UNSUPPORTED",
      domain: "",
      baseDomain: "",
      durationMs: Math.round(nowMs() - start),
      totalItems: 0,
      results: []
    };
  }

  if (!force) {
    const settings = await getSettings();
    if (isSiteProtected(target.hostname, target.baseDomain, settings.whitelist)) {
      return {
        success: false,
        blocked: "PROTECTED",
        domain: target.hostname,
        baseDomain: target.baseDomain,
        durationMs: Math.round(nowMs() - start),
        totalItems: 0,
        results: []
      };
    }
  }

  const effectiveSubdomains = includeSubdomains && target.canUseSubdomains;
  const active = normalizeCategories(categories);
  const resultsMap = new Map();

  if (active.size === 0) {
    return {
      success: false,
      blocked: "NO_CATEGORIES",
      domain: target.hostname,
      baseDomain: target.baseDomain,
      durationMs: Math.round(nowMs() - start),
      totalItems: 0,
      results: []
    };
  }

  const inPageFlags = {
    localStorage: active.has("localStorage"),
    sessionStorage: active.has("sessionStorage"),
    indexedDB: active.has("indexedDB"),
    cache: active.has("cache"),
    serviceWorkers: active.has("serviceWorkers"),
    fileSystems: active.has("fileSystems")
  };

  // Passo 1: descobrir abas alvo e storeId (quando há aba aberta)
  const [storeId, matchingTabIds] = await Promise.all([
    active.has("cookies") && tab?.id != null ? resolveCookieStoreId(tab.id) : Promise.resolve(undefined),
    tab?.id != null || allMatchingTabs
      ? findMatchingTabs(target, {
          includeSubdomains: effectiveSubdomains,
          allMatchingTabs,
          activeTabId: tab?.id ?? undefined
        })
      : Promise.resolve([])
  ]);

  const cookieTask = active.has("cookies")
    ? querySiteCookies({
        url: target.url,
        hostname: target.hostname,
        baseDomain: target.baseDomain,
        includeSubdomains: effectiveSubdomains,
        storeId
      }).then((cookies) => removeCookiesList(cookies))
    : Promise.resolve(null);

  const inPageTask =
    matchingTabIds.length > 0 && Object.values(inPageFlags).some(Boolean)
      ? runInPageCleanup(matchingTabIds, {
          target,
          includeSubdomains: effectiveSubdomains,
          flags: inPageFlags
        })
      : Promise.resolve(null);

  const historyTask = active.has("history")
    ? removeSiteHistory({
        hostname: target.hostname,
        baseDomain: target.baseDomain,
        includeSubdomains: effectiveSubdomains
      })
    : Promise.resolve(null);

  const downloadsTask = active.has("downloads")
    ? removeSiteDownloads({
        hostname: target.hostname,
        baseDomain: target.baseDomain,
        includeSubdomains: effectiveSubdomains
      })
    : Promise.resolve(null);

  const permissionsTask = active.has("sitePermissions")
    ? resetSitePermissions({
        origin: target.origin,
        hostname: target.hostname,
        baseDomain: target.baseDomain,
        includeSubdomains: effectiveSubdomains
      })
    : Promise.resolve(null);

  const [cookieOutcome, inPageOutcome, historyOutcome, downloadsOutcome, permissionsOutcome] =
    await Promise.allSettled([
      cookieTask,
      inPageTask,
      historyTask,
      downloadsTask,
      permissionsTask
    ]);

  const cookieStats = cookieOutcome.status === "fulfilled" ? cookieOutcome.value : null;
  const inPageStats = inPageOutcome.status === "fulfilled" ? inPageOutcome.value : null;
  const historyStats = historyOutcome.status === "fulfilled" ? historyOutcome.value : null;
  const downloadsStats = downloadsOutcome.status === "fulfilled" ? downloadsOutcome.value : null;
  const permissionsStats = permissionsOutcome.status === "fulfilled" ? permissionsOutcome.value : null;

  const extraHosts = [
    ...(cookieStats?.hosts || []),
    ...(inPageStats?.hosts || [])
  ];

  const targetOrigins = collectTargetOrigins({
    origin: target.origin,
    hostname: target.hostname,
    baseDomain: target.baseDomain,
    includeSubdomains: effectiveSubdomains,
    extraHosts
  });

  // Passo 2: browsingData.remove em paralelo para todas as camadas aplicáveis
  const bdCategories = ["cookies", "localStorage", "indexedDB", "cache", "serviceWorkers", "fileSystems"].filter(
    (id) => active.has(id)
  );
  const bdEntries = await Promise.all(
    bdCategories.map(async (id) => [id, await removeBrowsingDataSafe(targetOrigins, id)])
  );
  const bdMap = Object.fromEntries(bdEntries);

  let totalItems = 0;

  if (active.has("cookies")) {
    if (cookieOutcome.status === "rejected") {
      resultsMap.set("cookies", {
        id: "cookies",
        label: CATEGORY_MAP.cookies.label,
        status: bdMap.cookies?.ok ? "warn" : "error",
        detail: bdMap.cookies?.ok ? "Limpo via browsingData" : "Erro ao remover cookies",
        count: 0
      });
    } else {
      const removed = cookieStats?.removed || 0;
      const failed = cookieStats?.failed || 0;
      totalItems += removed;
      resultsMap.set("cookies", {
        id: "cookies",
        label: CATEGORY_MAP.cookies.label,
        status: failed > 0 && !bdMap.cookies?.ok ? "warn" : "success",
        detail: removed > 0 ? `${removed} removido(s)` : "Nenhum encontrado",
        count: removed
      });
    }
  }

  if (active.has("localStorage")) {
    const count = inPageStats?.localStorage || 0;
    totalItems += count;
    const ok = bdMap.localStorage?.ok || inPageStats?.available;
    resultsMap.set("localStorage", {
      id: "localStorage",
      label: CATEGORY_MAP.localStorage.label,
      status: ok ? "success" : "warn",
      detail: count > 0 ? `${count} chave(s)` : "Limpo",
      count
    });
  }

  if (active.has("sessionStorage")) {
    const count = inPageStats?.sessionStorage || 0;
    totalItems += count;
    const closedTab = matchingTabIds.length === 0;
    resultsMap.set("sessionStorage", {
      id: "sessionStorage",
      label: CATEGORY_MAP.sessionStorage.label,
      status: inPageStats?.available || closedTab ? "success" : "warn",
      detail: closedTab
        ? "Encerrado com a aba"
        : inPageStats?.available
          ? count > 0
            ? `${count} chave(s)`
            : "Limpo"
          : "Indisponível nesta aba",
      count
    });
  }

  if (active.has("indexedDB")) {
    const count = inPageStats?.indexedDB || 0;
    totalItems += count;
    const ok = bdMap.indexedDB?.ok || inPageStats?.available;
    resultsMap.set("indexedDB", {
      id: "indexedDB",
      label: CATEGORY_MAP.indexedDB.label,
      status: ok ? "success" : "warn",
      detail: count > 0 ? `${count} banco(s)` : "Limpo",
      count
    });
  }

  if (active.has("cache")) {
    const count = inPageStats?.cache || 0;
    totalItems += count;
    const ok = bdMap.cache?.ok || inPageStats?.available;
    resultsMap.set("cache", {
      id: "cache",
      label: CATEGORY_MAP.cache.label,
      status: ok ? "success" : "error",
      detail: count > 0 ? `${count} cache(s) + HTTP` : "Cache HTTP limpo",
      count
    });
  }

  if (active.has("serviceWorkers")) {
    const count = inPageStats?.serviceWorkers || 0;
    totalItems += count;
    const ok = bdMap.serviceWorkers?.ok || inPageStats?.available;
    resultsMap.set("serviceWorkers", {
      id: "serviceWorkers",
      label: CATEGORY_MAP.serviceWorkers.label,
      status: ok ? "success" : "warn",
      detail: count > 0 ? `${count} desregistrado(s)` : "Nenhum ativo",
      count
    });
  }

  if (active.has("fileSystems")) {
    const count = inPageStats?.fileSystems || 0;
    totalItems += count;
    const ok = bdMap.fileSystems?.ok || inPageStats?.available;
    resultsMap.set("fileSystems", {
      id: "fileSystems",
      label: CATEGORY_MAP.fileSystems.label,
      status: ok ? "success" : "warn",
      detail: count > 0 ? `${count} entrada(s) OPFS` : "Limpo",
      count
    });
  }

  if (active.has("history")) {
    if (historyOutcome.status === "rejected" || historyStats?.unsupported) {
      resultsMap.set("history", {
        id: "history",
        label: CATEGORY_MAP.history.label,
        status: "warn",
        detail: "Indisponível",
        count: 0
      });
    } else {
      const removed = historyStats?.removed || 0;
      totalItems += removed;
      resultsMap.set("history", {
        id: "history",
        label: CATEGORY_MAP.history.label,
        status: "success",
        detail: removed > 0 ? `${removed} URL(s)` : "Nenhuma URL",
        count: removed
      });
    }
  }

  if (active.has("downloads")) {
    if (downloadsOutcome.status === "rejected" || downloadsStats?.unsupported) {
      resultsMap.set("downloads", {
        id: "downloads",
        label: CATEGORY_MAP.downloads.label,
        status: "warn",
        detail: "Indisponível",
        count: 0
      });
    } else {
      const removed = downloadsStats?.removed || 0;
      totalItems += removed;
      resultsMap.set("downloads", {
        id: "downloads",
        label: CATEGORY_MAP.downloads.label,
        status: "success",
        detail: removed > 0 ? `${removed} registro(s)` : "Nenhum registro",
        count: removed
      });
    }
  }

  if (active.has("sitePermissions")) {
    if (permissionsOutcome.status === "rejected" || permissionsStats?.unsupported) {
      resultsMap.set("sitePermissions", {
        id: "sitePermissions",
        label: CATEGORY_MAP.sitePermissions.label,
        status: "warn",
        detail: "Indisponível",
        count: 0
      });
    } else {
      const resetCount = permissionsStats?.resetCount || 0;
      totalItems += resetCount;
      resultsMap.set("sitePermissions", {
        id: "sitePermissions",
        label: CATEGORY_MAP.sitePermissions.label,
        status: "success",
        detail: resetCount > 0 ? `${resetCount} resetada(s)` : "Já no padrão",
        count: resetCount
      });
    }
  }

  const results = CATEGORY_IDS.filter((id) => resultsMap.has(id)).map((id) => resultsMap.get(id));
  const durationMs = Math.max(1, Math.round(nowMs() - start));

  return {
    success: true,
    domain: target.hostname,
    baseDomain: target.baseDomain,
    scope: effectiveSubdomains ? `*.${target.baseDomain}` : target.hostname,
    tabsAffected: matchingTabIds.length,
    originsCleaned: targetOrigins.length,
    durationMs,
    totalItems,
    results
  };
}
