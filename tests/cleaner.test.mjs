import test from "node:test";
import assert from "node:assert/strict";

import { CATEGORY_IDS, SITE_PERMISSION_TYPES } from "../src/core/constants.js";
import { cleanSite, clearExtensionPermissionOverrides } from "../src/core/cleaner.js";
import {
  deleteSingleItem,
  exportCookiesJson,
  importCookiesJson,
  inspectDetailedItems,
  saveSingleCookie
} from "../src/core/inspector.js";
import { isSiteAutoCleanListed, toggleAutoCleanDomain } from "../src/core/settings.js";

function installChromeMock({
  cookies = [],
  rejectPartitionKey = false,
  rejectWebSql = false,
  rejectHttpCache = false,
  historyItems = [],
  downloadsItems = [],
  permissionSettings = {},
  whitelist = [],
  autoCleanMode = "off",
  autoCleanDomains = [],
  tabs = [{ id: 1, url: "https://app.site.com.br/home" }],
  inPageResult = {
    skipped: false,
    host: "app.site.com.br",
    sessionStorage: 2,
    localStorage: 3,
    indexedDB: 1,
    cache: 2,
    serviceWorkers: 1,
    fileSystems: 4
  }
} = {}) {
  const calls = {
    removedCookies: [],
    setCookies: [],
    browsingData: [],
    historyDeleted: [],
    downloadsErased: [],
    downloadsFileRemoved: [],
    contentSettingsSet: [],
    contentSettingsClear: [],
    scripts: 0,
    storage: {
      limpasites_settings: { whitelist, autoCleanMode, autoCleanDomains }
    }
  };

  const contentSettings = {};
  for (const perm of SITE_PERMISSION_TYPES) {
    contentSettings[perm.key] = {
      async get() {
        return { setting: permissionSettings[perm.key] ?? perm.defaultSetting };
      },
      async set(details) {
        calls.contentSettingsSet.push({ type: perm.key, ...details });
      },
      async clear() {
        calls.contentSettingsClear.push(perm.key);
      }
    };
  }

  globalThis.chrome = {
    storage: {
      local: {
        async get(key) {
          return { [key]: calls.storage[key] };
        },
        async set(obj) {
          Object.assign(calls.storage, obj);
        }
      }
    },
    tabs: {
      async query() {
        return tabs;
      }
    },
    cookies: {
      async getAllCookieStores() {
        return [{ id: "0", tabIds: tabs.map((t) => t.id) }];
      },
      async getAll(filter) {
        if (rejectPartitionKey && "partitionKey" in filter) {
          throw new Error("partitionKey unsupported");
        }
        return cookies.filter((c) => {
          if (filter.storeId && c.storeId && c.storeId !== filter.storeId) return false;
          if (filter.url) {
            const u = new URL(filter.url);
            const cd = c.domain.replace(/^\./, "");
            return u.hostname === cd || u.hostname.endsWith("." + cd);
          }
          if (filter.domain) {
            const fd = filter.domain.replace(/^\./, "");
            const cd = c.domain.replace(/^\./, "");
            return cd === fd || cd.endsWith("." + fd) || fd.endsWith("." + cd);
          }
          return true;
        });
      },
      async set(details) {
        calls.setCookies.push(details);
        return { ...details };
      },
      async remove(details) {
        calls.removedCookies.push(details);
        return details;
      }
    },
    scripting: {
      async executeScript() {
        calls.scripts++;
        return [{ result: inPageResult }];
      }
    },
    browsingData: {
      async remove(options, dataToRemove) {
        calls.browsingData.push({ options, dataToRemove });
        if (rejectWebSql && dataToRemove.webSQL) {
          throw new Error("webSQL deprecated");
        }
        if (rejectHttpCache && dataToRemove.cache) {
          throw new Error("cache flag error");
        }
      }
    },
    history: {
      async search() {
        return historyItems;
      },
      async deleteUrl({ url }) {
        calls.historyDeleted.push(url);
      }
    },
    downloads: {
      async search() {
        return downloadsItems;
      },
      async erase({ id }) {
        calls.downloadsErased.push(id);
      },
      async removeFile(id) {
        calls.downloadsFileRemoved.push(id);
      }
    },
    contentSettings
  };

  return calls;
}

test("cleanSite executa todas as 10 camadas com filtragem estrita de downloads e reset seguro de permissões", async () => {
  const calls = installChromeMock({
    cookies: [
      { name: "sid", value: "abc", domain: ".site.com.br", path: "/", secure: true, storeId: "0" },
      { name: "prefs", value: "dark", domain: "app.site.com.br", path: "/", secure: true, storeId: "0" },
      {
        name: "chip",
        value: "1",
        domain: "app.site.com.br",
        path: "/",
        secure: true,
        storeId: "0",
        partitionKey: { topLevelSite: "https://embed.example" }
      },
      { name: "other", value: "nope", domain: "evil-site.com.br", path: "/", secure: true, storeId: "0" }
    ],
    historyItems: [
      { url: "https://app.site.com.br/login" },
      { url: "https://docs.site.com.br/guia" },
      { url: "https://notsite.com.br/app.site.com.br" }
    ],
    downloadsItems: [
      { id: 101, url: "https://app.site.com.br/report.pdf" },
      { id: 102, finalUrl: "https://cdn.site.com.br/file.zip" },
      { id: 103, url: "https://terceiro.com/app.site.com.br.pdf" }
    ],
    permissionSettings: {
      notifications: "allow",
      camera: "allow",
      popups: "block" // já no padrão, não deve chamar set
    }
  });

  const outcome = await cleanSite({
    tab: { id: 1, url: "https://app.site.com.br/home" },
    categories: CATEGORY_IDS,
    includeSubdomains: true,
    allMatchingTabs: true
  });

  assert.equal(outcome.success, true);
  assert.equal(outcome.results.length, 10);
  assert.equal(calls.removedCookies.length, 3);
  assert.equal(calls.removedCookies.some((c) => c.name === "other"), false);
  assert.equal(calls.removedCookies.some((c) => c.partitionKey), true);

  assert.deepEqual(calls.historyDeleted, [
    "https://app.site.com.br/login",
    "https://docs.site.com.br/guia"
  ]);

  // Downloads: usa erase apenas para o domínio, NUNCA removeFile
  assert.deepEqual(calls.downloadsErased, [101, 102]);
  assert.equal(calls.downloadsFileRemoved.length, 0);

  // Permissões: reseta apenas notifications e camera via set(), NUNCA chama clear({})
  assert.equal(calls.contentSettingsClear.length, 0);
  assert.ok(calls.contentSettingsSet.some((s) => s.type === "notifications" && s.setting === "ask"));
  assert.ok(calls.contentSettingsSet.some((s) => s.type === "camera" && s.setting === "ask"));
  assert.equal(calls.contentSettingsSet.some((s) => s.type === "popups"), false);

  // 3 cookies + 3 local + 2 session + 1 IDB + 2 cache + 1 SW + 4 OPFS + 2 history + 2 downloads + 2 perms = 22
  assert.equal(outcome.totalItems, 22);
  assert.equal(outcome.scope, "*.site.com.br");
});

test("cleanSite funciona para aba já fechada (tab.id == null) sem falhar", async () => {
  const calls = installChromeMock({
    tabs: [],
    cookies: [{ name: "auto", value: "1", domain: "app.site.com.br", path: "/", secure: true, storeId: "0" }]
  });

  const outcome = await cleanSite({
    tab: { id: null, url: "https://app.site.com.br/home" },
    categories: ["cookies", "sessionStorage", "cache"],
    includeSubdomains: true,
    allMatchingTabs: false
  });

  assert.equal(outcome.success, true);
  assert.equal(calls.scripts, 0);
  assert.equal(calls.removedCookies.length, 1);
  assert.equal(outcome.results.find((r) => r.id === "sessionStorage").detail, "Encerrado com a aba");
});

test("cleanSite no modo Só Cookies não toca em history, downloads, permissions ou scripting", async () => {
  const calls = installChromeMock({
    cookies: [{ name: "a", value: "1", domain: "app.site.com.br", path: "/", secure: true, storeId: "0" }],
    historyItems: [{ url: "https://app.site.com.br/login" }],
    downloadsItems: [{ id: 1, url: "https://app.site.com.br/a.pdf" }]
  });

  const outcome = await cleanSite({
    tab: { id: 1, url: "https://app.site.com.br/home" },
    categories: ["cookies"],
    includeSubdomains: false
  });

  assert.equal(outcome.success, true);
  assert.equal(outcome.results.length, 1);
  assert.equal(calls.scripts, 0);
  assert.equal(calls.historyDeleted.length, 0);
  assert.equal(calls.downloadsErased.length, 0);
  assert.equal(calls.contentSettingsSet.length, 0);
});

test("cleanSite faz fallback quando partitionKey, webSQL ou cache falham", async () => {
  const calls = installChromeMock({
    rejectPartitionKey: true,
    rejectWebSql: true,
    rejectHttpCache: true,
    cookies: [{ name: "legacy", value: "ok", domain: "app.site.com.br", path: "/", secure: true, storeId: "0" }]
  });

  const outcome = await cleanSite({
    tab: { id: 1, url: "https://app.site.com.br/home" },
    categories: ["cookies", "cache", "fileSystems"],
    includeSubdomains: true
  });

  assert.equal(outcome.success, true);
  assert.equal(calls.removedCookies.length, 1);
  assert.equal(outcome.results.find((r) => r.id === "cache").status, "success");
  assert.equal(outcome.results.find((r) => r.id === "fileSystems").status, "success");
  assert.ok(calls.browsingData.some((b) => b.dataToRemove.cacheStorage === true && !b.dataToRemove.cache));
  assert.ok(calls.browsingData.some((b) => b.dataToRemove.fileSystems === true && !b.dataToRemove.webSQL));
});

test("cleanSite bloqueia limpeza em site protegido (whitelist)", async () => {
  const calls = installChromeMock({
    whitelist: ["site.com.br"],
    cookies: [{ name: "sid", value: "keep", domain: "app.site.com.br", path: "/", secure: true, storeId: "0" }]
  });

  const outcome = await cleanSite({
    tab: { id: 1, url: "https://app.site.com.br/home" },
    categories: CATEGORY_IDS,
    includeSubdomains: true
  });

  assert.equal(outcome.success, false);
  assert.equal(outcome.blocked, "PROTECTED");
  assert.equal(calls.removedCookies.length, 0);
  assert.equal(calls.browsingData.length, 0);
});

test("clearExtensionPermissionOverrides chama clear apenas quando acionado explicitamente", async () => {
  const calls = installChromeMock();
  const res = await clearExtensionPermissionOverrides();
  assert.equal(res.ok, true);
  assert.equal(calls.contentSettingsClear.length, SITE_PERMISSION_TYPES.length);
});

test("saveSingleCookie preserva hostOnly e omite expirationDate em cookies de sessão", async () => {
  const calls = installChromeMock();
  const res = await saveSingleCookie({
    name: "host_sid",
    value: "novo-valor",
    domain: "app.site.com.br",
    hostOnly: true,
    path: "/",
    secure: true,
    httpOnly: true,
    session: true,
    expirationDate: 1999999999
  });

  assert.equal(res.ok, true);
  assert.equal(calls.setCookies.length, 1);
  assert.equal("domain" in calls.setCookies[0], false);
  assert.equal("expirationDate" in calls.setCookies[0], false);
  assert.equal(calls.setCookies[0].value, "novo-valor");
});

test("exportCookiesJson não trunca valores >4KB e importCookiesJson valida JSON e importa", async () => {
  const bigValue = "z".repeat(5200);
  const calls = installChromeMock({
    cookies: [
      { name: "big", value: bigValue, domain: ".site.com.br", hostOnly: false, path: "/", secure: true, httpOnly: true, storeId: "0" }
    ]
  });

  const exported = await exportCookiesJson({
    tab: { id: 1, url: "https://app.site.com.br/home" },
    includeSubdomains: true
  });
  assert.equal(exported.ok, true);
  assert.equal(exported.cookies[0].value.length, 5200);

  const badImport = await importCookiesJson({
    tab: { id: 1, url: "https://app.site.com.br/home" },
    rawJson: "{invalido"
  });
  assert.equal(badImport.ok, false);

  const okImport = await importCookiesJson({
    tab: { id: 1, url: "https://app.site.com.br/home" },
    rawJson: JSON.stringify([
      { name: "imp1", value: "v1", secure: true },
      { name: "", value: "invalid" }
    ])
  });
  assert.equal(okImport.ok, true);
  assert.equal(okImport.imported, 1);
  assert.equal(okImport.failed, 1);
  assert.equal(calls.setCookies[0].name, "imp1");
});

test("inspectDetailedItems trunca valores maiores que 4KB e deleteSingleItem remove 1 cookie", async () => {
  const bigValue = "x".repeat(5000);
  const calls = installChromeMock({
    cookies: [
      { name: "big", value: bigValue, domain: ".site.com.br", path: "/", secure: true, httpOnly: true, storeId: "0" }
    ]
  });

  const res = await inspectDetailedItems({
    tab: { id: 1, url: "https://app.site.com.br/home" },
    includeSubdomains: true,
    kind: "cookies"
  });

  assert.equal(res.items.length, 1);
  assert.equal(res.items[0].truncated, true);
  assert.equal(res.items[0].value.length, 4096);
  assert.equal(res.items[0].sizeBytes, 5000);

  const del = await deleteSingleItem({
    tab: { id: 1, url: "https://app.site.com.br/home" },
    item: res.items[0]
  });
  assert.equal(del.ok, true);
  assert.equal(calls.removedCookies.length, 1);
  assert.equal(calls.removedCookies[0].name, "big");
});

test("toggleAutoCleanDomain ativa modo list automaticamente e isSiteAutoCleanListed casa subdomínios", async () => {
  installChromeMock({ autoCleanMode: "off", autoCleanDomains: [] });

  const added = await toggleAutoCleanDomain("SITE.COM.BR");
  assert.equal(added.listed, true);
  assert.equal(added.settings.autoCleanMode, "list");
  assert.equal(isSiteAutoCleanListed("app.site.com.br", "site.com.br", added.settings.autoCleanDomains), true);
  assert.equal(isSiteAutoCleanListed("outro.com", "outro.com", added.settings.autoCleanDomains), false);

  const removed = await toggleAutoCleanDomain("site.com.br");
  assert.equal(removed.listed, false);
  assert.equal(removed.settings.autoCleanDomains.length, 0);
});
