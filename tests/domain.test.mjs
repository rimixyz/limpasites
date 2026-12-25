import test from "node:test";
import assert from "node:assert/strict";

import {
  buildCookieUrl,
  canExpandSubdomains,
  collectTargetOrigins,
  cookieDedupKey,
  getBaseDomain,
  hostnameMatchesTarget,
  isIpOrLocalhost,
  isSupportedUrl,
  parseTabTarget
} from "../src/core/domain.js";

test("isSupportedUrl aceita apenas http/https e rejeita protocolos internos", () => {
  assert.equal(isSupportedUrl("https://example.com"), true);
  assert.equal(isSupportedUrl("http://localhost:3000/app"), true);
  assert.equal(isSupportedUrl("chrome://extensions"), false);
  assert.equal(isSupportedUrl("chrome-extension://abc/popup.html"), false);
  assert.equal(isSupportedUrl("edge://settings"), false);
  assert.equal(isSupportedUrl("brave://flags"), false);
  assert.equal(isSupportedUrl("about:blank"), false);
  assert.equal(isSupportedUrl("file:///tmp/index.html"), false);
  assert.equal(isSupportedUrl("not a url"), false);
  assert.equal(isSupportedUrl(""), false);
});

test("isIpOrLocalhost identifica localhost, IPv4 e IPv6", () => {
  assert.equal(isIpOrLocalhost("localhost"), true);
  assert.equal(isIpOrLocalhost("app.localhost"), true);
  assert.equal(isIpOrLocalhost("127.0.0.1"), true);
  assert.equal(isIpOrLocalhost("192.168.0.10"), true);
  assert.equal(isIpOrLocalhost("::1"), true);
  assert.equal(isIpOrLocalhost("[::1]"), true);
  assert.equal(isIpOrLocalhost("example.com"), false);
  assert.equal(isIpOrLocalhost("sub.site.com.br"), false);
});

test("getBaseDomain trata subdomínios, TLDs compostos e IPs", () => {
  assert.equal(getBaseDomain("www.google.com"), "google.com");
  assert.equal(getBaseDomain("mail.accounts.google.com"), "google.com");
  assert.equal(getBaseDomain("app.empresa.com.br"), "empresa.com.br");
  assert.equal(getBaseDomain("empresa.com.br"), "empresa.com.br");
  assert.equal(getBaseDomain("sub.example.co.uk"), "example.co.uk");
  assert.equal(getBaseDomain("example.com"), "example.com");
  assert.equal(getBaseDomain("localhost"), "localhost");
  assert.equal(getBaseDomain("127.0.0.1"), "127.0.0.1");
  assert.equal(getBaseDomain("APP.SITE.COM.BR."), "site.com.br");
});

test("canExpandSubdomains desabilita expansão para IP e localhost", () => {
  assert.equal(canExpandSubdomains("app.site.com"), true);
  assert.equal(canExpandSubdomains("site.com"), true);
  assert.equal(canExpandSubdomains("localhost"), false);
  assert.equal(canExpandSubdomains("127.0.0.1"), false);
});

test("hostnameMatchesTarget respeita includeSubdomains e evita falsos positivos", () => {
  assert.equal(hostnameMatchesTarget("api.example.com", "www.example.com", "example.com", true), true);
  assert.equal(hostnameMatchesTarget(".example.com", "www.example.com", "example.com", true), true);
  assert.equal(hostnameMatchesTarget("notexample.com", "www.example.com", "example.com", true), false);
  assert.equal(hostnameMatchesTarget("api.example.com", "www.example.com", "example.com", false), false);
  assert.equal(hostnameMatchesTarget("www.example.com", "www.example.com", "example.com", false), true);
  assert.equal(hostnameMatchesTarget("sub.localhost", "localhost", "localhost", true), false);
});

test("buildCookieUrl lida com secure, ponto inicial e IPv6", () => {
  assert.equal(
    buildCookieUrl({ secure: true, domain: ".example.com", path: "/app" }),
    "https://example.com/app"
  );
  assert.equal(
    buildCookieUrl({ secure: false, domain: "localhost", path: "" }),
    "http://localhost/"
  );
  assert.equal(
    buildCookieUrl({ secure: true, domain: "::1", path: "/" }),
    "https://[::1]/"
  );
});

test("cookieDedupKey diferencia storeId e partitionKey", () => {
  const base = { name: "sid", domain: ".example.com", path: "/", storeId: "0" };
  const incognito = { ...base, storeId: "1" };
  const partitioned = { ...base, partitionKey: { topLevelSite: "https://other.com" } };
  assert.notEqual(cookieDedupKey(base), cookieDedupKey(incognito));
  assert.notEqual(cookieDedupKey(base), cookieDedupKey(partitioned));
  assert.equal(cookieDedupKey(base), cookieDedupKey({ ...base }));
});

test("collectTargetOrigins inclui origin atual, baseDomain e hosts extras válidos apenas", () => {
  const origins = collectTargetOrigins({
    origin: "https://app.site.com.br:8443",
    hostname: "app.site.com.br",
    baseDomain: "site.com.br",
    includeSubdomains: true,
    extraHosts: ["auth.site.com.br", "tracker.terceiro.com", ".site.com.br"]
  });

  assert.ok(origins.includes("https://app.site.com.br:8443"));
  assert.ok(origins.includes("https://app.site.com.br"));
  assert.ok(origins.includes("https://site.com.br"));
  assert.ok(origins.includes("http://site.com.br"));
  assert.ok(origins.includes("https://auth.site.com.br"));
  assert.equal(origins.some((o) => o.includes("terceiro.com")), false);
});

test("parseTabTarget devolve metadados completos", () => {
  const parsed = parseTabTarget("https://mail.site.com.br/inbox");
  assert.equal(parsed.supported, true);
  assert.equal(parsed.hostname, "mail.site.com.br");
  assert.equal(parsed.baseDomain, "site.com.br");
  assert.equal(parsed.protocol, "HTTPS");
  assert.equal(parsed.origin, "https://mail.site.com.br");
  assert.equal(parsed.canUseSubdomains, true);

  const unsupported = parseTabTarget("chrome://settings");
  assert.equal(unsupported.supported, false);
});
