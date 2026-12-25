/**
 * Constantes centrais do LimpaSites v1.0.
 * Compartilhadas entre Service Worker, Popup e Testes.
 */

export const STORAGE_KEY_SETTINGS = "limpasites_settings";

export const CATEGORY_IDS = [
  "cookies",
  "localStorage",
  "sessionStorage",
  "indexedDB",
  "cache",
  "serviceWorkers",
  "fileSystems",
  "history",
  "downloads",
  "sitePermissions"
];

export const CATEGORIES = [
  {
    id: "cookies",
    label: "Cookies",
    shortLabel: "Cookies",
    description: "Sessão, subdomínios e particionados (CHIPS)"
  },
  {
    id: "localStorage",
    label: "Local Storage",
    shortLabel: "Local",
    description: "Preferências e dados persistentes do origin"
  },
  {
    id: "sessionStorage",
    label: "Session Storage",
    shortLabel: "Session",
    description: "Dados temporários das abas abertas deste site"
  },
  {
    id: "indexedDB",
    label: "IndexedDB",
    shortLabel: "IndexedDB",
    description: "Bancos locais e caches offline estruturados"
  },
  {
    id: "cache",
    label: "Cache & Cache Storage",
    shortLabel: "Cache",
    description: "Cache HTTP de rede e de Service Workers"
  },
  {
    id: "serviceWorkers",
    label: "Service Workers",
    shortLabel: "Workers",
    description: "Workers ativos em segundo plano no origin"
  },
  {
    id: "fileSystems",
    label: "OPFS / File Systems",
    shortLabel: "OPFS",
    description: "OPFS, FileSystem e WebSQL do origin"
  },
  {
    id: "history",
    label: "Histórico do site",
    shortLabel: "Histórico",
    description: "URLs visitadas deste domínio no navegador"
  },
  {
    id: "downloads",
    label: "Downloads do site",
    shortLabel: "Downloads",
    description: "Registros do histórico (mantém os arquivos)"
  },
  {
    id: "sitePermissions",
    label: "Permissões do site",
    shortLabel: "Permissões",
    description: "Notificações, localização, câmera, mic e pop-ups"
  }
];

export const CATEGORY_MAP = Object.fromEntries(CATEGORIES.map((c) => [c.id, c]));

export const SITE_PERMISSION_TYPES = [
  { key: "notifications", label: "Notificações", defaultSetting: "ask" },
  { key: "location", label: "Localização", defaultSetting: "ask" },
  { key: "camera", label: "Câmera", defaultSetting: "ask" },
  { key: "microphone", label: "Microfone", defaultSetting: "ask" },
  { key: "popups", label: "Pop-ups", defaultSetting: "block" },
  { key: "automaticDownloads", label: "Downloads automáticos", defaultSetting: "ask" }
];

export const PRESETS = {
  all: {
    id: "all",
    label: "Tudo",
    buttonLabel: "Limpar tudo deste site",
    description: "Apaga todas as 10 camadas (dados locais, histórico, downloads e permissões).",
    categories: [...CATEGORY_IDS]
  },
  cookies: {
    id: "cookies",
    label: "Só Cookies",
    buttonLabel: "Limpar cookies deste site",
    description: "Remoção instantânea de cookies, preservando storages e histórico.",
    categories: ["cookies"]
  },
  sessionCache: {
    id: "sessionCache",
    label: "Sessão & Cache",
    buttonLabel: "Limpar sessão e cache",
    description: "Cookies, SessionStorage, Cache e Workers. Mantém LocalStorage e Histórico.",
    categories: ["cookies", "sessionStorage", "cache", "serviceWorkers"]
  }
};

export function createDefaultCategoriesMap(value = true) {
  return Object.fromEntries(CATEGORY_IDS.map((id) => [id, value]));
}

export const DEFAULT_SETTINGS = {
  mode: "simples",
  preset: "all",
  selectedCategories: createDefaultCategoriesMap(true),
  includeSubdomains: true,
  allMatchingTabs: true,
  autoReload: true,
  confirmBeforeClean: true,
  showNotification: false,
  showBadge: true,
  whitelist: [],
  autoCleanMode: "off",
  autoCleanDelaySec: 15,
  autoCleanPreset: "cookies",
  autoCleanDomains: []
};

export const COMPOUND_TLDS = new Set([
  "com.br", "org.br", "net.br", "gov.br", "edu.br", "mil.br", "art.br",
  "co.uk", "org.uk", "ac.uk",
  "com.au", "net.au", "org.au",
  "co.jp", "ne.jp", "or.jp",
  "co.kr", "co.in",
  "com.mx", "com.ar", "com.cn",
  "co.za", "co.nz", "com.sg", "com.hk", "com.tw", "com.tr", "com.pt",
  "co.il", "com.pl", "com.ua", "com.es",
  "com.co", "com.pe", "com.ve", "com.uy", "com.py", "com.bo", "com.ec",
  "com.pk", "com.ng", "com.eg", "com.ph"
]);

export const INTERNAL_PROTOCOLS = [
  "chrome:",
  "chrome-extension:",
  "about:",
  "edge:",
  "brave:",
  "opera:",
  "vivaldi:",
  "file:",
  "view-source:",
  "devtools:",
  "data:",
  "javascript:"
];

export const MAX_TARGET_ORIGINS = 100;
export const INSPECTOR_PREVIEW_MAX_BYTES = 4096;
export const INSPECTOR_PAGE_SIZE = 60;
export const IDB_DELETE_TIMEOUT_MS = 800;
