/**
 * Utilitários puros de domínio, URL, cookies e origins.
 * Sem dependência de APIs chrome.* (100% testáveis em Node).
 */

import { COMPOUND_TLDS, INTERNAL_PROTOCOLS, MAX_TARGET_ORIGINS } from "./constants.js";

/**
 * Normaliza um hostname para lowercase sem ponto inicial ou final.
 * Preserva colchetes de IPv6 apenas via helper dedicado quando necessário.
 */
export function normalizeHostname(host) {
  if (!host || typeof host !== "string") return "";
  return host.trim().toLowerCase().replace(/^\.+/, "").replace(/\.+$/, "");
}

/**
 * Verifica se a URL é http:// ou https:// válida e não pertence a protocolo interno.
 */
export function isSupportedUrl(url) {
  if (!url || typeof url !== "string") return false;
  const lower = url.trim().toLowerCase();
  if (INTERNAL_PROTOCOLS.some((protocol) => lower.startsWith(protocol))) {
    return false;
  }
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Detecta localhost, *.localhost, IPv4 e IPv6.
 */
export function isIpOrLocalhost(hostname) {
  const clean = normalizeHostname(hostname);
  if (!clean) return false;
  if (clean === "localhost" || clean.endsWith(".localhost")) return true;
  // IPv4
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(clean)) return true;
  // IPv6 (com ou sem colchetes)
  if (clean.includes(":") || (clean.startsWith("[") && clean.endsWith("]"))) return true;
  return false;
}

/**
 * Extrai o domínio base (registrável) a partir de um hostname.
 * Trata TLDs compostos (ex: .com.br, .co.uk) e preserva IP/localhost.
 */
export function getBaseDomain(hostname) {
  const clean = normalizeHostname(hostname);
  if (!clean) return "";
  if (isIpOrLocalhost(clean)) return clean;

  const parts = clean.split(".").filter(Boolean);
  if (parts.length <= 2) return clean;

  const lastTwo = parts.slice(-2).join(".");
  if (COMPOUND_TLDS.has(lastTwo) && parts.length >= 3) {
    return parts.slice(-3).join(".");
  }

  return parts.slice(-2).join(".");
}

/**
 * Indica se o hostname permite expansão de subdomínios (*.baseDomain).
 */
export function canExpandSubdomains(hostname) {
  const clean = normalizeHostname(hostname);
  return Boolean(clean) && !isIpOrLocalhost(clean);
}

/**
 * Verifica se um hostname candidato pertence ao escopo alvo.
 */
export function hostnameMatchesTarget(candidateHost, targetHostname, baseDomain, includeSubdomains = true) {
  const candidate = normalizeHostname(candidateHost);
  const target = normalizeHostname(targetHostname);
  const base = normalizeHostname(baseDomain || getBaseDomain(target));

  if (!candidate || !target) return false;

  if (!includeSubdomains || isIpOrLocalhost(target)) {
    return candidate === target;
  }

  return candidate === base || candidate.endsWith("." + base);
}

/**
 * Monta a URL válida exigida por chrome.cookies.remove().
 */
export function buildCookieUrl(cookie) {
  const protocol = cookie.secure ? "https://" : "http://";
  let cleanDomain = normalizeHostname(cookie.domain || "");
  if (cleanDomain.includes(":") && !cleanDomain.startsWith("[")) {
    cleanDomain = `[${cleanDomain}]`;
  }
  const path = cookie.path && cookie.path.startsWith("/") ? cookie.path : "/";
  return `${protocol}${cleanDomain}${path}`;
}

/**
 * Chave composta de deduplicação para cookies (suporta storeId e CHIPS/partitionKey).
 */
export function cookieDedupKey(cookie) {
  const store = cookie.storeId || "0";
  const partition = cookie.partitionKey ? JSON.stringify(cookie.partitionKey) : "";
  const domain = (cookie.domain || "").toLowerCase();
  const path = cookie.path || "/";
  return `${store}|${partition}|${cookie.name}|${domain}|${path}`;
}

/**
 * Formata um hostname para uso em origin URL (protegendo IPv6).
 */
function formatOriginHost(hostname) {
  const clean = normalizeHostname(hostname);
  if (clean.includes(":") && !clean.startsWith("[")) {
    return `[${clean}]`;
  }
  return clean;
}

/**
 * Coleta origins deduplicados (https e http) dentro do escopo alvo.
 */
export function collectTargetOrigins({
  origin,
  hostname,
  baseDomain,
  includeSubdomains = true,
  extraHosts = []
}) {
  const target = normalizeHostname(hostname);
  const base = normalizeHostname(baseDomain || getBaseDomain(target));
  const origins = new Set();

  if (origin && isSupportedUrl(origin)) {
    try {
      origins.add(new URL(origin).origin);
    } catch {
      // ignora origin inválido
    }
  }

  const hosts = new Set();
  if (target) hosts.add(target);

  if (includeSubdomains && !isIpOrLocalhost(target) && base) {
    hosts.add(base);
  }

  for (const rawHost of extraHosts) {
    const clean = normalizeHostname(rawHost);
    if (clean && hostnameMatchesTarget(clean, target, base, includeSubdomains)) {
      hosts.add(clean);
    }
  }

  for (const host of hosts) {
    if (origins.size >= MAX_TARGET_ORIGINS) break;
    const formatted = formatOriginHost(host);
    // Se já houver origin com porta customizada, mantém; para hosts gerais inclui https e http
    const httpsOrigin = `https://${formatted}`;
    const httpOrigin = `http://${formatted}`;
    origins.add(httpsOrigin);
    if (origins.size < MAX_TARGET_ORIGINS) {
      origins.add(httpOrigin);
    }
  }

  return Array.from(origins).slice(0, MAX_TARGET_ORIGINS);
}

/**
 * Analisa a URL de uma aba e devolve metadados estruturados.
 */
export function parseTabTarget(url) {
  if (!isSupportedUrl(url)) {
    return {
      supported: false,
      url: url || "",
      origin: "",
      hostname: "",
      baseDomain: "",
      protocol: "",
      canUseSubdomains: false
    };
  }

  const parsed = new URL(url);
  const hostname = normalizeHostname(parsed.hostname);
  const baseDomain = getBaseDomain(hostname);

  return {
    supported: true,
    url: parsed.href,
    origin: parsed.origin,
    hostname,
    baseDomain,
    protocol: parsed.protocol.replace(":", "").toUpperCase(),
    canUseSubdomains: canExpandSubdomains(hostname)
  };
}
