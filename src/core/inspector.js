/**
 * Inspetor granular lazy-loaded do LimpaSites v1.0.
 * Permite consultar contagens rápidas, listar itens por camada (com truncamento de valores grandes)
 * e excluir itens individuais ou em lote sem pesar em PCs fracos.
 */

import { INSPECTOR_PREVIEW_MAX_BYTES } from "./constants.js";
import {
  buildCookieUrl,
  hostnameMatchesTarget,
  isIpOrLocalhost,
  isSupportedUrl,
  normalizeHostname,
  parseTabTarget
} from "./domain.js";
import {
  inspectCustomSitePermissions,
  querySiteCookies,
  resolveCookieStoreId
} from "./cleaner.js";

/**
 * Coleta resumo rápido de contagens nas 8 camadas para o site atual.
 */
export async function inspectSiteSummary({ tab, includeSubdomains = true }) {
  const target = parseTabTarget(tab?.url || "");
  if (!target.supported) {
    return { supported: false, counts: null, estimatedBytes: 0 };
  }

  const effectiveSubdomains = includeSubdomains && target.canUseSubdomains;

  const [cookieCountRes, historyCountRes, downloadsCountRes, permsCountRes, inPageRes] = await Promise.allSettled([
    (async () => {
      const storeId = await resolveCookieStoreId(tab?.id);
      const cookies = await querySiteCookies({
        url: target.url,
        hostname: target.hostname,
        baseDomain: target.baseDomain,
        includeSubdomains: effectiveSubdomains,
        storeId
      });
      return cookies.length;
    })(),
    (async () => {
      if (!chrome.history?.search) return 0;
      const text = effectiveSubdomains && !isIpOrLocalhost(target.hostname)
        ? target.baseDomain
        : target.hostname;
      const items = await chrome.history.search({ text, startTime: 0, maxResults: 500 });
      let count = 0;
      for (const item of items || []) {
        if (!item?.url || !isSupportedUrl(item.url)) continue;
        try {
          if (hostnameMatchesTarget(new URL(item.url).hostname, target.hostname, target.baseDomain, effectiveSubdomains)) {
            count++;
          }
        } catch {
          // ignora URL inválida
        }
      }
      return count;
    })(),
    (async () => {
      if (!chrome.downloads?.search) return 0;
      const items = await chrome.downloads.search({});
      let count = 0;
      for (const item of items || []) {
        const urls = [item?.url, item?.finalUrl, item?.referrer].filter(Boolean);
        const hit = urls.some((u) => {
          if (!isSupportedUrl(u)) return false;
          try {
            return hostnameMatchesTarget(new URL(u).hostname, target.hostname, target.baseDomain, effectiveSubdomains);
          } catch {
            return false;
          }
        });
        if (hit) count++;
      }
      return count;
    })(),
    inspectCustomSitePermissions({ origin: target.origin }),
    (async () => {
      if (tab?.id == null || !chrome.scripting?.executeScript) return null;
      const [frame] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: async () => {
          const stats = {
            localStorage: 0,
            sessionStorage: 0,
            indexedDB: 0,
            cache: 0,
            serviceWorkers: 0,
            fileSystems: 0,
            estimatedBytes: 0
          };
          try {
            stats.localStorage = window.localStorage.length;
          } catch {
            // bloqueado
          }
          try {
            stats.sessionStorage = window.sessionStorage.length;
          } catch {
            // bloqueado
          }
          try {
            if (window.indexedDB?.databases) {
              const dbs = await window.indexedDB.databases();
              stats.indexedDB = (dbs || []).filter((d) => d?.name).length;
            }
          } catch {
            // bloqueado
          }
          try {
            if ("caches" in window && window.caches.keys) {
              const keys = await window.caches.keys();
              stats.cache = keys.length;
            }
          } catch {
            // bloqueado
          }
          try {
            if (navigator.serviceWorker?.getRegistrations) {
              const regs = await navigator.serviceWorker.getRegistrations();
              stats.serviceWorkers = regs.length;
            }
          } catch {
            // bloqueado
          }
          try {
            if (navigator.storage?.getDirectory) {
              const dir = await navigator.storage.getDirectory();
              let n = 0;
              for await (const _entry of dir.entries()) {
                n++;
                if (n >= 500) break;
              }
              stats.fileSystems = n;
            }
          } catch {
            // OPFS indisponível
          }
          try {
            if (navigator.storage?.estimate) {
              const est = await navigator.storage.estimate();
              stats.estimatedBytes = est?.usage || 0;
            }
          } catch {
            // ignora estimate
          }
          return stats;
        }
      });
      return frame?.result || null;
    })()
  ]);

  const inPage = inPageRes.status === "fulfilled" ? inPageRes.value : null;
  const permsInfo = permsCountRes.status === "fulfilled" ? permsCountRes.value : null;

  return {
    supported: true,
    domain: target.hostname,
    baseDomain: target.baseDomain,
    inPageAvailable: Boolean(inPage),
    estimatedBytes: inPage?.estimatedBytes || 0,
    counts: {
      cookies: cookieCountRes.status === "fulfilled" ? cookieCountRes.value : 0,
      localStorage: inPage ? inPage.localStorage : null,
      sessionStorage: inPage ? inPage.sessionStorage : null,
      indexedDB: inPage ? inPage.indexedDB : null,
      cache: inPage ? inPage.cache : null,
      serviceWorkers: inPage ? inPage.serviceWorkers : null,
      fileSystems: inPage ? inPage.fileSystems : null,
      history: historyCountRes.status === "fulfilled" ? historyCountRes.value : 0,
      downloads: downloadsCountRes.status === "fulfilled" ? downloadsCountRes.value : 0,
      sitePermissions: permsInfo && !permsInfo.unsupported ? permsInfo.customCount : null
    }
  };
}

/**
 * Lê chaves e valores de localStorage ou sessionStorage no frame principal.
 * Trunca previews maiores que INSPECTOR_PREVIEW_MAX_BYTES mantendo o tamanho real.
 */
async function readWebStorageItems(tabId, areaName) {
  if (tabId == null || !chrome.scripting?.executeScript) return [];
  const [frame] = await chrome.scripting.executeScript({
    target: { tabId },
    func: (storageType, maxBytes) => {
      try {
        const storage = storageType === "sessionStorage" ? window.sessionStorage : window.localStorage;
        const encoder = typeof TextEncoder === "function" ? new TextEncoder() : null;
        const items = [];
        for (let i = 0; i < storage.length; i++) {
          const key = storage.key(i);
          if (key === null) continue;
          const raw = storage.getItem(key) ?? "";
          const sizeBytes = encoder ? encoder.encode(raw).length : raw.length;
          const truncated = raw.length > maxBytes;
          items.push({
            kind: storageType,
            key,
            value: truncated ? raw.slice(0, maxBytes) : raw,
            sizeBytes,
            truncated
          });
        }
        items.sort((a, b) => a.key.localeCompare(b.key));
        return items;
      } catch {
        return [];
      }
    },
    args: [areaName, INSPECTOR_PREVIEW_MAX_BYTES]
  });
  return frame?.result || [];
}

/**
 * Lista IndexedDB, Cache Storage, Service Workers e entradas OPFS.
 */
async function readStoragePlusItems(tabId) {
  if (tabId == null || !chrome.scripting?.executeScript) return [];
  const [frame] = await chrome.scripting.executeScript({
    target: { tabId },
    func: async () => {
      const items = [];

      try {
        if (window.indexedDB?.databases) {
          const dbs = await window.indexedDB.databases();
          for (const db of dbs || []) {
            if (!db?.name) continue;
            items.push({
              kind: "indexedDB",
              key: db.name,
              label: db.name,
              meta: `v${db.version ?? 1}`,
              value: `Banco IndexedDB "${db.name}" (versão ${db.version ?? 1})`
            });
          }
        }
      } catch {
        // bloqueado
      }

      try {
        if ("caches" in window && window.caches.keys) {
          const keys = await window.caches.keys();
          for (const name of keys) {
            let count = 0;
            try {
              const cache = await window.caches.open(name);
              const reqs = await cache.keys();
              count = reqs.length;
            } catch {
              count = 0;
            }
            items.push({
              kind: "cache",
              key: name,
              label: name,
              meta: `${count} item(ns)`,
              value: `Cache Storage "${name}" com ${count} resposta(s) armazenada(s)`
            });
          }
        }
      } catch {
        // bloqueado
      }

      try {
        if (navigator.serviceWorker?.getRegistrations) {
          const regs = await navigator.serviceWorker.getRegistrations();
          for (const reg of regs) {
            const scriptUrl = reg.active?.scriptURL || reg.waiting?.scriptURL || reg.installing?.scriptURL || "";
            const state = reg.active?.state || reg.waiting?.state || reg.installing?.state || "ativo";
            items.push({
              kind: "serviceWorkers",
              key: reg.scope,
              label: reg.scope,
              meta: state,
              value: scriptUrl || reg.scope
            });
          }
        }
      } catch {
        // bloqueado
      }

      try {
        if (navigator.storage?.getDirectory) {
          const dir = await navigator.storage.getDirectory();
          for await (const [name, handle] of dir.entries()) {
            const entryType = handle?.kind || "file";
            items.push({
              kind: "fileSystems",
              key: name,
              label: name,
              meta: entryType === "directory" ? "Pasta" : "Arquivo",
              value: `Entrada OPFS (${entryType}): ${name}`
            });
          }
        }
      } catch {
        // OPFS indisponível
      }

      return items;
    }
  });
  return frame?.result || [];
}

/**
 * Carrega itens detalhados de acordo com a sub-aba do Inspetor.
 */
export async function inspectDetailedItems({ tab, includeSubdomains = true, kind = "cookies" }) {
  const target = parseTabTarget(tab?.url || "");
  if (!target.supported) {
    return { supported: false, items: [] };
  }

  const effectiveSubdomains = includeSubdomains && target.canUseSubdomains;

  if (kind === "cookies") {
    const storeId = await resolveCookieStoreId(tab?.id);
    const cookies = await querySiteCookies({
      url: target.url,
      hostname: target.hostname,
      baseDomain: target.baseDomain,
      includeSubdomains: effectiveSubdomains,
      storeId
    });
    const items = cookies
      .map((c) => {
        const val = c.value ?? "";
        const truncated = val.length > INSPECTOR_PREVIEW_MAX_BYTES;
        return {
          kind: "cookies",
          key: c.name,
          name: c.name,
          value: truncated ? val.slice(0, INSPECTOR_PREVIEW_MAX_BYTES) : val,
          sizeBytes: val.length,
          truncated,
          domain: c.domain,
          hostOnly: Boolean(c.hostOnly),
          path: c.path,
          secure: Boolean(c.secure),
          httpOnly: Boolean(c.httpOnly),
          sameSite: c.sameSite || "unspecified",
          session: Boolean(c.session),
          expirationDate: c.expirationDate || null,
          storeId: c.storeId || "0",
          partitionKey: c.partitionKey || null
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name) || a.domain.localeCompare(b.domain));

    return { supported: true, kind, items };
  }

  if (kind === "localStorage" || kind === "sessionStorage") {
    const items = await readWebStorageItems(tab?.id, kind);
    return { supported: true, kind, items };
  }

  if (kind === "storagePlus") {
    const items = await readStoragePlusItems(tab?.id);
    return { supported: true, kind, items };
  }

  return { supported: true, kind, items: [] };
}

/**
 * Remove um único cookie.
 */
export async function deleteSingleCookie(cookie) {
  const details = {
    url: buildCookieUrl(cookie),
    name: cookie.name
  };
  if (cookie.storeId) details.storeId = cookie.storeId;
  if (cookie.partitionKey) details.partitionKey = cookie.partitionKey;

  const removed = await chrome.cookies.remove(details);
  return { ok: removed !== null && removed !== undefined };
}

/**
 * Remove uma única chave de localStorage ou sessionStorage.
 */
export async function deleteSingleStorageKey(tabId, areaName, key) {
  const [frame] = await chrome.scripting.executeScript({
    target: { tabId },
    func: (storageType, k) => {
      try {
        const storage = storageType === "sessionStorage" ? window.sessionStorage : window.localStorage;
        storage.removeItem(k);
        return true;
      } catch {
        return false;
      }
    },
    args: [areaName, key]
  });
  return { ok: Boolean(frame?.result) };
}

/**
 * Remove um único item de Storage+ (IndexedDB, Cache Storage, Service Worker ou OPFS).
 */
export async function deleteSingleStoragePlusItem(tabId, kind, key) {
  const [frame] = await chrome.scripting.executeScript({
    target: { tabId },
    func: async (itemKind, itemKey) => {
      try {
        if (itemKind === "indexedDB" && window.indexedDB) {
          await new Promise((resolve) => {
            const timer = setTimeout(resolve, 800);
            try {
              const req = window.indexedDB.deleteDatabase(itemKey);
              req.onsuccess = () => { clearTimeout(timer); resolve(); };
              req.onerror = () => { clearTimeout(timer); resolve(); };
              req.onblocked = () => { clearTimeout(timer); resolve(); };
            } catch {
              clearTimeout(timer);
              resolve();
            }
          });
          return true;
        }
        if (itemKind === "cache" && "caches" in window) {
          return await window.caches.delete(itemKey);
        }
        if (itemKind === "serviceWorkers" && navigator.serviceWorker) {
          const regs = await navigator.serviceWorker.getRegistrations();
          const match = regs.find((r) => r.scope === itemKey);
          if (match) return await match.unregister();
          return false;
        }
        if (itemKind === "fileSystems" && navigator.storage?.getDirectory) {
          const dir = await navigator.storage.getDirectory();
          await dir.removeEntry(itemKey, { recursive: true });
          return true;
        }
        return false;
      } catch {
        return false;
      }
    },
    args: [kind, key]
  });
  return { ok: Boolean(frame?.result) };
}

/**
 * Remove qualquer item individual suportado pelo inspetor.
 */
export async function deleteSingleItem({ tab, item }) {
  if (!item?.kind) return { ok: false };
  if (item.kind === "cookies") return await deleteSingleCookie(item);
  if (item.kind === "localStorage" || item.kind === "sessionStorage") {
    return await deleteSingleStorageKey(tab?.id, item.kind, item.key);
  }
  return await deleteSingleStoragePlusItem(tab?.id, item.kind, item.key);
}

/**
 * Remove em lote os itens filtrados no inspetor.
 */
export async function deleteBatchItems({ tab, items = [] }) {
  if (!Array.isArray(items) || items.length === 0) {
    return { ok: true, removed: 0 };
  }

  let removed = 0;
  const settled = await Promise.allSettled(
    items.map((item) => deleteSingleItem({ tab, item }))
  );
  for (const res of settled) {
    if (res.status === "fulfilled" && res.value?.ok) removed++;
  }
  return { ok: true, removed };
}

const VALID_SAME_SITE = new Set(["no_restriction", "lax", "strict", "unspecified"]);

function buildCookieSetDetails(cookie, fallbackHostname = "") {
  const rawDomain = cookie.domain || fallbackHostname;
  const normalized = normalizeHostname(rawDomain);
  const path = cookie.path && cookie.path.startsWith("/") ? cookie.path : "/";
  const details = {
    url: buildCookieUrl({
      secure: Boolean(cookie.secure),
      domain: normalized,
      path
    }),
    name: String(cookie.name),
    value: cookie.value == null ? "" : String(cookie.value),
    path,
    secure: Boolean(cookie.secure),
    httpOnly: Boolean(cookie.httpOnly)
  };

  if (cookie.sameSite && VALID_SAME_SITE.has(cookie.sameSite)) {
    details.sameSite = cookie.sameSite;
  }

  // Preserva comportamento host-only: só passa domain se NÃO for hostOnly ou começar com ponto
  const isHostOnly =
    cookie.hostOnly === true ||
    (cookie.hostOnly === undefined && typeof cookie.domain === "string" && !cookie.domain.startsWith("."));

  if (!isHostOnly && rawDomain) {
    details.domain = rawDomain;
  }

  // Só define expiração se não for cookie de sessão
  if (!cookie.session && typeof cookie.expirationDate === "number" && Number.isFinite(cookie.expirationDate)) {
    details.expirationDate = cookie.expirationDate;
  }

  if (cookie.storeId) details.storeId = cookie.storeId;
  if (cookie.partitionKey) details.partitionKey = cookie.partitionKey;

  return details;
}

/**
 * Salva/atualiza um único cookie preservando hostOnly, storeId, partitionKey e sessão.
 */
export async function saveSingleCookie(cookie, fallbackHostname = "") {
  if (!cookie?.name || !chrome.cookies?.set) return { ok: false };
  const details = buildCookieSetDetails(cookie, fallbackHostname);
  const saved = await chrome.cookies.set(details);
  return { ok: Boolean(saved), cookie: saved || null };
}

/**
 * Atualiza ou cria uma única chave em localStorage ou sessionStorage.
 */
export async function saveSingleStorageKey(tabId, areaName, key, value) {
  if (tabId == null || !key || !chrome.scripting?.executeScript) return { ok: false };
  const [frame] = await chrome.scripting.executeScript({
    target: { tabId },
    func: (storageType, k, v) => {
      try {
        const storage = storageType === "sessionStorage" ? window.sessionStorage : window.localStorage;
        storage.setItem(k, v);
        return true;
      } catch {
        return false;
      }
    },
    args: [areaName, String(key), String(value ?? "")]
  });
  return { ok: Boolean(frame?.result) };
}

/**
 * Salva um item editado no Inspetor (cookie, localStorage ou sessionStorage).
 */
export async function saveSingleItem({ tab, item }) {
  if (!item?.kind) return { ok: false };
  const target = parseTabTarget(tab?.url || "");
  if (item.kind === "cookies") {
    return await saveSingleCookie(item, target.hostname);
  }
  if (item.kind === "localStorage" || item.kind === "sessionStorage") {
    return await saveSingleStorageKey(tab?.id, item.kind, item.key, item.value);
  }
  return { ok: false, error: "READONLY_KIND" };
}

/**
 * Exporta todos os cookies do site em formato JSON completo (sem truncamento de 4 KB).
 */
export async function exportCookiesJson({ tab, includeSubdomains = true }) {
  const target = parseTabTarget(tab?.url || "");
  if (!target.supported) {
    return { ok: false, error: "UNSUPPORTED", cookies: [] };
  }

  const effectiveSubdomains = includeSubdomains && target.canUseSubdomains;
  const storeId = tab?.id != null ? await resolveCookieStoreId(tab.id) : undefined;
  const cookies = await querySiteCookies({
    url: target.url,
    hostname: target.hostname,
    baseDomain: target.baseDomain,
    includeSubdomains: effectiveSubdomains,
    storeId
  });

  const clean = cookies.map((c) => {
    const entry = {
      name: c.name,
      value: c.value ?? "",
      domain: c.domain,
      hostOnly: Boolean(c.hostOnly),
      path: c.path || "/",
      secure: Boolean(c.secure),
      httpOnly: Boolean(c.httpOnly),
      sameSite: c.sameSite || "unspecified",
      session: Boolean(c.session)
    };
    if (!c.session && typeof c.expirationDate === "number") {
      entry.expirationDate = c.expirationDate;
    }
    if (c.partitionKey) {
      entry.partitionKey = c.partitionKey;
    }
    return entry;
  });

  return {
    ok: true,
    domain: target.hostname,
    count: clean.length,
    cookies: clean
  };
}

/**
 * Importa uma lista JSON de cookies para a aba atual.
 */
export async function importCookiesJson({ tab, rawJson }) {
  const target = parseTabTarget(tab?.url || "");
  if (!target.supported) {
    return { ok: false, error: "UNSUPPORTED", imported: 0, failed: 0, total: 0 };
  }

  let parsed;
  try {
    parsed = typeof rawJson === "string" ? JSON.parse(rawJson) : rawJson;
  } catch {
    return { ok: false, error: "JSON inválido", imported: 0, failed: 0, total: 0 };
  }

  const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.cookies) ? parsed.cookies : null;
  if (!list) {
    return { ok: false, error: "Esperado um array JSON ou objeto { cookies: [...] }", imported: 0, failed: 0, total: 0 };
  }

  const storeId = tab?.id != null ? await resolveCookieStoreId(tab.id) : undefined;
  let imported = 0;
  let failed = 0;

  const tasks = list.map((raw) => {
    if (!raw || typeof raw !== "object" || typeof raw.name !== "string" || !raw.name.trim()) {
      return Promise.resolve({ ok: false });
    }
    const candidate = {
      ...raw,
      domain: raw.domain || target.hostname,
      storeId: storeId || raw.storeId
    };
    return saveSingleCookie(candidate, target.hostname);
  });

  const settled = await Promise.allSettled(tasks);
  for (const res of settled) {
    if (res.status === "fulfilled" && res.value?.ok) imported++;
    else failed++;
  }

  return { ok: true, imported, failed, total: list.length };
}
