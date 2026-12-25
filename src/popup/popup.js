/**
 * LimpaSites v1.0 — Controlador do Popup (Vanilla ES Module, zero dependências).
 * Carrega instantaneamente, executa resumo em segundo plano e faz lazy-load do Inspetor.
 */

import {
  CATEGORIES,
  CATEGORY_IDS,
  CATEGORY_MAP,
  INSPECTOR_PAGE_SIZE,
  PRESETS,
  createDefaultCategoriesMap
} from "../core/constants.js";
import { parseTabTarget } from "../core/domain.js";
import {
  getSettings,
  isSiteAutoCleanListed,
  isSiteProtected,
  saveSettings,
  toggleAutoCleanDomain,
  toggleProtectedSite
} from "../core/settings.js";

const state = {
  tab: null,
  target: null,
  settings: null,
  summary: null,
  activeSubtab: "categories",
  inspectorKind: "cookies",
  inspectorLoaded: false,
  inspectorItems: [],
  inspectorVisibleLimit: INSPECTOR_PAGE_SIZE,
  inspectorExpandedKey: null,
  pendingClean: null,
  previousView: "simple",
  reloadTimer: null,
  isCleaning: false
};

const el = {};

function cacheElements() {
  const ids = [
    "tab-mode-simples",
    "tab-mode-avancado",
    "site-favicon",
    "site-favicon-fallback",
    "site-host",
    "site-protocol",
    "site-sub",
    "btn-toggle-shield",
    "protected-banner",
    "btn-unprotect-inline",
    "view-unsupported",
    "unsupported-desc",
    "view-simple",
    "view-advanced",
    "view-confirm",
    "view-results",
    "preset-group",
    "simple-preset-desc",
    "simple-total-chip",
    "simple-scope-chip",
    "simple-subdomains-row",
    "simple-subdomains-hint",
    "chk-simple-subdomains",
    "chk-simple-reload",
    "btn-simple-clean",
    "btn-simple-clean-label",
    "subtab-categories",
    "subtab-inspector",
    "subtab-options",
    "panel-categories",
    "panel-inspector",
    "panel-options",
    "btn-select-all-cats",
    "btn-select-none-cats",
    "categories-list",
    "btn-advanced-clean",
    "btn-advanced-clean-label",
    "inspector-kind-tabs",
    "inspector-search",
    "btn-inspector-refresh",
    "btn-inspector-delete-filtered",
    "cookies-json-bar",
    "btn-cookies-export",
    "btn-cookies-copy-json",
    "btn-cookies-toggle-import",
    "cookies-import-panel",
    "cookies-import-text",
    "cookies-import-file",
    "btn-cookies-import-cancel",
    "btn-cookies-import-apply",
    "inspector-count-label",
    "inspector-status-msg",
    "inspector-list",
    "btn-inspector-more",
    "opt-subdomains-row",
    "opt-include-subdomains",
    "opt-all-tabs",
    "opt-auto-reload",
    "opt-confirm",
    "opt-notification",
    "opt-badge",
    "autoclean-mode-group",
    "autoclean-config",
    "opt-autoclean-delay",
    "opt-autoclean-preset",
    "autoclean-list-wrap",
    "btn-autoclean-toggle-current",
    "autoclean-domains-list",
    "whitelist-count",
    "whitelist-list",
    "maintenance-status",
    "btn-clear-perm-overrides",
    "confirm-title",
    "confirm-desc",
    "confirm-chips",
    "btn-confirm-cancel",
    "btn-confirm-proceed",
    "results-status-badge",
    "results-timing",
    "results-total",
    "results-list",
    "reload-bar",
    "reload-countdown-text",
    "btn-reload-cancel",
    "btn-reload-now",
    "results-manual-actions",
    "btn-results-back",
    "btn-results-reload"
  ];
  for (const id of ids) {
    el[id] = document.getElementById(id);
  }
}

function sendRuntimeMessage(payload) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(payload, (response) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      resolve(response);
    });
  });
}

function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function getEffectiveSubdomains() {
  return Boolean(state.settings?.includeSubdomains && state.target?.canUseSubdomains);
}

function getSelectedCategoryIds() {
  return CATEGORY_IDS.filter((id) => Boolean(state.settings?.selectedCategories?.[id]));
}

function getProtectionKey() {
  if (!state.target?.supported) return "";
  return state.target.baseDomain || state.target.hostname;
}

function isCurrentSiteProtected() {
  if (!state.target?.supported) return false;
  return isSiteProtected(
    state.target.hostname,
    state.target.baseDomain,
    state.settings?.whitelist || []
  );
}

function clearReloadCountdown() {
  if (state.reloadTimer) {
    clearInterval(state.reloadTimer);
    state.reloadTimer = null;
  }
}

function showMainView(name) {
  el["view-unsupported"].classList.toggle("hidden", name !== "unsupported");
  el["view-simple"].classList.toggle("hidden", name !== "simple");
  el["view-advanced"].classList.toggle("hidden", name !== "advanced");
  el["view-confirm"].classList.toggle("hidden", name !== "confirm");
  el["view-results"].classList.toggle("hidden", name !== "results");
}

function renderSiteCard() {
  if (!state.target?.supported) {
    el["site-host"].textContent = "Página interna";
    el["site-protocol"].textContent = "N/A";
    el["site-protocol"].classList.remove("http");
    el["site-sub"].textContent = "Sem dados locais de site";
    el["btn-toggle-shield"].disabled = true;
    el["btn-toggle-shield"].classList.remove("is-protected");
    el["protected-banner"].classList.add("hidden");
    el["site-favicon"].classList.add("hidden");
    el["site-favicon-fallback"].classList.remove("hidden");
    return;
  }

  el["site-host"].textContent = state.target.hostname;
  el["site-protocol"].textContent = state.target.protocol;
  el["site-protocol"].classList.toggle("http", state.target.protocol === "HTTP");

  // Favicon com fallback limpo
  if (state.tab?.favIconUrl && /^https?:|^data:image\//.test(state.tab.favIconUrl)) {
    el["site-favicon"].src = state.tab.favIconUrl;
    el["site-favicon"].classList.remove("hidden");
    el["site-favicon-fallback"].classList.add("hidden");
    el["site-favicon"].onerror = () => {
      el["site-favicon"].classList.add("hidden");
      el["site-favicon-fallback"].classList.remove("hidden");
    };
  } else {
    el["site-favicon"].classList.add("hidden");
    el["site-favicon-fallback"].classList.remove("hidden");
  }

  updateSiteSubtitle();

  const protectedSite = isCurrentSiteProtected();
  const shield = el["btn-toggle-shield"];
  shield.disabled = false;
  shield.classList.toggle("is-protected", protectedSite);
  shield.setAttribute("aria-pressed", String(protectedSite));
  shield.title = protectedSite
    ? "Remover proteção deste site"
    : "Proteger site contra limpeza acidental";
  el["protected-banner"].classList.toggle("hidden", !protectedSite);

  updateCleanButtonsState();
}

function updateSiteSubtitle() {
  if (!state.target?.supported) return;
  const parts = [];
  if (state.summary?.counts) {
    const c = state.summary.counts;
    const cookiesCount = c.cookies ?? 0;
    const keysCount = (c.localStorage ?? 0) + (c.sessionStorage ?? 0);
    parts.push(`${cookiesCount} cookie${cookiesCount === 1 ? "" : "s"}`);
    if (state.summary.inPageAvailable) {
      parts.push(`${keysCount} chave${keysCount === 1 ? "" : "s"}`);
    }
    if (state.summary.estimatedBytes > 0) {
      parts.push(formatBytes(state.summary.estimatedBytes));
    }
  } else {
    if (state.target.canUseSubdomains && state.target.baseDomain !== state.target.hostname) {
      parts.push(state.target.baseDomain);
    }
    parts.push("Lendo dados…");
  }
  el["site-sub"].textContent = parts.join(" · ");
}

function countItemsForCategories(categoryIds) {
  const counts = state.summary?.counts;
  if (!counts) return null;
  let total = 0;
  let hasAny = false;
  for (const id of categoryIds) {
    if (typeof counts[id] === "number") {
      total += counts[id];
      hasAny = true;
    }
  }
  return hasAny ? total : null;
}

function updateCleanButtonsState() {
  const protectedSite = isCurrentSiteProtected();
  const selectedIds = getSelectedCategoryIds();
  const preset = PRESETS[state.settings.preset] || PRESETS.all;

  el["btn-simple-clean-label"].textContent = protectedSite
    ? "Site protegido"
    : preset.buttonLabel;
  el["btn-simple-clean"].disabled = protectedSite || state.isCleaning;

  el["btn-advanced-clean-label"].textContent = protectedSite
    ? "Site protegido"
    : selectedIds.length > 0
      ? `Limpar selecionados (${selectedIds.length})`
      : "Selecione ao menos 1 camada";
  el["btn-advanced-clean"].disabled = protectedSite || selectedIds.length === 0 || state.isCleaning;
}

function renderModeTabs() {
  const isSimple = state.settings.mode === "simples";
  el["tab-mode-simples"].classList.toggle("active", isSimple);
  el["tab-mode-simples"].setAttribute("aria-selected", String(isSimple));
  el["tab-mode-avancado"].classList.toggle("active", !isSimple);
  el["tab-mode-avancado"].setAttribute("aria-selected", String(!isSimple));

  if (!state.target?.supported) {
    showMainView("unsupported");
    return;
  }

  if (el["view-confirm"].classList.contains("hidden") && el["view-results"].classList.contains("hidden")) {
    showMainView(isSimple ? "simple" : "advanced");
  }
}

function renderSimpleView() {
  const presetKey = state.settings.preset || "all";
  const preset = PRESETS[presetKey] || PRESETS.all;

  for (const btn of el["preset-group"].querySelectorAll(".pill-btn")) {
    const active = btn.dataset.preset === preset.id;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-checked", String(active));
  }

  el["simple-preset-desc"].textContent = preset.description;

  const detected = countItemsForCategories(preset.categories);
  if (detected === null) {
    el["simple-total-chip"].textContent = "Calculando itens…";
  } else {
    el["simple-total-chip"].textContent = `${detected} item(ns) detectado(s)`;
  }

  const effectiveSubs = getEffectiveSubdomains();
  el["simple-scope-chip"].textContent = effectiveSubs
    ? `*.${state.target?.baseDomain || ""}`
    : state.target?.hostname || "local";

  const canSubs = Boolean(state.target?.canUseSubdomains);
  el["simple-subdomains-row"].classList.toggle("disabled", !canSubs);
  el["chk-simple-subdomains"].disabled = !canSubs;
  el["chk-simple-subdomains"].checked = effectiveSubs;
  el["simple-subdomains-hint"].textContent = canSubs
    ? `Aplica para *.${state.target.baseDomain}`
    : "Não aplicável a IP / localhost";

  el["chk-simple-reload"].checked = Boolean(state.settings.autoReload);
  updateCleanButtonsState();
}

function renderCategoriesList() {
  const list = el["categories-list"];
  list.textContent = "";
  const counts = state.summary?.counts || null;

  for (const cat of CATEGORIES) {
    const label = document.createElement("label");
    label.className = "toggle-row";

    const info = document.createElement("div");
    info.className = "toggle-info";

    const titleRow = document.createElement("div");
    titleRow.className = "toggle-title-row";

    const title = document.createElement("span");
    title.className = "toggle-title";
    title.textContent = cat.label;

    const pill = document.createElement("span");
    pill.className = "count-pill";
    const value = counts ? counts[cat.id] : undefined;
    if (typeof value === "number") {
      pill.textContent = String(value);
      if (value > 0) pill.classList.add("has-items");
    } else if (counts && value === null) {
      pill.textContent = "—";
    } else {
      pill.textContent = "…";
    }

    titleRow.append(title, pill);

    const sub = document.createElement("span");
    sub.className = "toggle-sub";
    sub.textContent = cat.description;

    info.append(titleRow, sub);

    const input = document.createElement("input");
    input.type = "checkbox";
    input.className = "switch-input";
    input.checked = Boolean(state.settings.selectedCategories[cat.id]);
    input.dataset.category = cat.id;

    input.addEventListener("change", async () => {
      state.settings = await saveSettings({
        selectedCategories: { [cat.id]: input.checked }
      });
      updateCleanButtonsState();
    });

    const track = document.createElement("span");
    track.className = "switch-track";
    track.setAttribute("aria-hidden", "true");

    label.append(info, input, track);
    list.appendChild(label);
  }

  updateCleanButtonsState();
}

function renderOptionsPanel() {
  const canSubs = Boolean(state.target?.canUseSubdomains);
  el["opt-subdomains-row"].classList.toggle("disabled", !canSubs);
  el["opt-include-subdomains"].disabled = !canSubs;
  el["opt-include-subdomains"].checked = Boolean(state.settings.includeSubdomains);
  el["opt-all-tabs"].checked = Boolean(state.settings.allMatchingTabs);
  el["opt-auto-reload"].checked = Boolean(state.settings.autoReload);
  el["opt-confirm"].checked = Boolean(state.settings.confirmBeforeClean);
  el["opt-notification"].checked = Boolean(state.settings.showNotification);
  el["opt-badge"].checked = Boolean(state.settings.showBadge);

  const acMode = state.settings.autoCleanMode || "off";
  for (const btn of el["autoclean-mode-group"].querySelectorAll(".pill-btn")) {
    btn.classList.toggle("active", btn.dataset.acMode === acMode);
  }
  el["autoclean-config"].classList.toggle("hidden", acMode === "off");
  el["opt-autoclean-delay"].value = String(state.settings.autoCleanDelaySec ?? 15);
  el["opt-autoclean-preset"].value = state.settings.autoCleanPreset || "cookies";

  const acDomains = state.settings.autoCleanDomains || [];
  const acBox = el["autoclean-domains-list"];
  acBox.textContent = "";
  const currentKey = getProtectionKey();
  const isCurrentListed = state.target?.supported && isSiteAutoCleanListed(
    state.target.hostname,
    state.target.baseDomain,
    acDomains
  );
  el["btn-autoclean-toggle-current"].disabled = !state.target?.supported;
  el["btn-autoclean-toggle-current"].textContent = isCurrentListed
    ? `✓ ${currentKey} na auto-limpeza`
    : currentKey
      ? `+ Auto-limpar ${currentKey}`
      : "+ Auto-limpar site atual";

  el["autoclean-list-wrap"].classList.toggle("hidden", acMode === "all");

  if (acDomains.length === 0) {
    const empty = document.createElement("div");
    empty.className = "whitelist-empty";
    empty.textContent = "Nenhum domínio na auto-limpeza.";
    acBox.appendChild(empty);
  } else {
    for (const domain of acDomains) {
      const row = document.createElement("div");
      row.className = "whitelist-row";

      const name = document.createElement("span");
      name.textContent = domain;

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "link-btn";
      btn.textContent = "Remover";
      btn.addEventListener("click", async () => {
        const nextList = (state.settings.autoCleanDomains || []).filter((item) => item !== domain);
        state.settings = await saveSettings({ autoCleanDomains: nextList });
        renderOptionsPanel();
      });

      row.append(name, btn);
      acBox.appendChild(row);
    }
  }

  const wl = state.settings.whitelist || [];
  el["whitelist-count"].textContent = String(wl.length);
  const wlBox = el["whitelist-list"];
  wlBox.textContent = "";

  if (wl.length === 0) {
    const empty = document.createElement("div");
    empty.className = "whitelist-empty";
    empty.textContent = "Nenhum site protegido. Use o ícone de escudo no topo.";
    wlBox.appendChild(empty);
    return;
  }

  for (const domain of wl) {
    const row = document.createElement("div");
    row.className = "whitelist-row";

    const name = document.createElement("span");
    name.textContent = domain;

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "link-btn";
    btn.textContent = "Remover";
    btn.addEventListener("click", async () => {
      const nextList = (state.settings.whitelist || []).filter((item) => item !== domain);
      state.settings = await saveSettings({ whitelist: nextList });
      renderSiteCard();
      renderOptionsPanel();
    });

    row.append(name, btn);
    wlBox.appendChild(row);
  }
}

function switchSubtab(subtab) {
  state.activeSubtab = subtab;
  const scrollBox = document.getElementById("main-scroll");
  if (scrollBox) scrollBox.scrollTop = 0;

  for (const btn of document.querySelectorAll("#advanced-subtabs .subtab-btn")) {
    btn.classList.toggle("active", btn.dataset.subtab === subtab);
  }
  el["panel-categories"].classList.toggle("hidden", subtab !== "categories");
  el["panel-inspector"].classList.toggle("hidden", subtab !== "inspector");
  el["panel-options"].classList.toggle("hidden", subtab !== "options");

  if (subtab === "inspector" && !state.inspectorLoaded) {
    loadInspectorItems();
  }
  if (subtab === "options") {
    renderOptionsPanel();
  }
}

async function fetchSummary() {
  if (!state.target?.supported) return;
  try {
    const summary = await sendRuntimeMessage({
      action: "INSPECT_SUMMARY",
      tab: state.tab,
      includeSubdomains: getEffectiveSubdomains()
    });
    state.summary = summary;
    updateSiteSubtitle();
    renderSimpleView();
    renderCategoriesList();
  } catch {
    el["site-sub"].textContent = state.target.baseDomain || state.target.hostname;
  }
}

function itemUniqueId(item) {
  return `${item.kind}|${item.domain || ""}|${item.path || ""}|${item.storeId || ""}|${item.key || item.name || ""}`;
}

function getFilteredInspectorItems() {
  const query = (el["inspector-search"].value || "").trim().toLowerCase();
  if (!query) return state.inspectorItems;
  return state.inspectorItems.filter((item) => {
    const hay = `${item.name || ""} ${item.key || ""} ${item.label || ""} ${item.domain || ""} ${item.value || ""}`.toLowerCase();
    return hay.includes(query);
  });
}

function setInspectorStatus(text) {
  el["inspector-status-msg"].textContent = text;
  if (text) {
    setTimeout(() => {
      if (el["inspector-status-msg"].textContent === text) {
        el["inspector-status-msg"].textContent = "";
      }
    }, 2200);
  }
}

function createTrashSvg() {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "13");
  svg.setAttribute("height", "13");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.9");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.innerHTML =
    '<polyline points="3 6 5 6 21 6"></polyline>' +
    '<path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path>' +
    '<path d="M10 11v6"></path><path d="M14 11v6"></path>';
  return svg;
}

function buildItemBadges(item) {
  const badges = [];
  if (item.kind === "cookies") {
    badges.push({ text: item.domain, cls: "" });
    if (item.httpOnly) badges.push({ text: "HttpOnly", cls: "accent" });
    if (item.secure) badges.push({ text: "Secure", cls: "" });
    if (item.partitionKey) badges.push({ text: "Part.", cls: "warn" });
    badges.push({ text: item.session ? "Sessão" : "Persist.", cls: "" });
  } else if (item.kind === "localStorage" || item.kind === "sessionStorage") {
    badges.push({ text: formatBytes(item.sizeBytes || 0), cls: "" });
    if (item.truncated) badges.push({ text: "Truncado", cls: "warn" });
  } else {
    const kindLabels = {
      indexedDB: "IndexedDB",
      cache: "Cache",
      serviceWorkers: "Worker",
      fileSystems: "OPFS"
    };
    badges.push({ text: kindLabels[item.kind] || item.kind, cls: "accent" });
    if (item.meta) badges.push({ text: item.meta, cls: "" });
  }
  return badges;
}

function renderInspectorList() {
  const isCookiesTab = state.inspectorKind === "cookies";
  el["cookies-json-bar"].classList.toggle("hidden", !isCookiesTab);
  if (!isCookiesTab) {
    el["cookies-import-panel"].classList.add("hidden");
  }

  const filtered = getFilteredInspectorItems();
  const list = el["inspector-list"];
  list.textContent = "";

  el["inspector-count-label"].textContent = `${filtered.length} item(ns)`;
  el["btn-inspector-delete-filtered"].disabled = filtered.length === 0 || isCurrentSiteProtected();

  if (filtered.length === 0) {
    const empty = document.createElement("div");
    empty.className = "inspector-empty";
    empty.textContent = state.inspectorItems.length === 0
      ? "Nenhum item encontrado nesta camada."
      : "Nenhum resultado para o filtro atual.";
    list.appendChild(empty);
    el["btn-inspector-more"].classList.add("hidden");
    return;
  }

  const visible = filtered.slice(0, state.inspectorVisibleLimit);
  const frag = document.createDocumentFragment();

  for (const item of visible) {
    const uid = itemUniqueId(item);
    const expanded = state.inspectorExpandedKey === uid;

    const card = document.createElement("div");
    card.className = "inspector-item";

    const head = document.createElement("div");
    head.className = "inspector-item-head";

    const info = document.createElement("div");
    info.className = "inspector-item-info";

    const keyEl = document.createElement("div");
    keyEl.className = "inspector-item-key";
    keyEl.textContent = item.label || item.name || item.key || "(sem nome)";

    const badgesWrap = document.createElement("div");
    badgesWrap.className = "inspector-badges";
    for (const b of buildItemBadges(item)) {
      const span = document.createElement("span");
      span.className = b.cls ? `mini-badge ${b.cls}` : "mini-badge";
      span.textContent = b.text;
      badgesWrap.appendChild(span);
    }

    info.append(keyEl, badgesWrap);

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "del-item-btn";
    delBtn.title = "Apagar este item";
    delBtn.setAttribute("aria-label", `Apagar ${item.name || item.key}`);
    delBtn.disabled = isCurrentSiteProtected();
    delBtn.appendChild(createTrashSvg());

    delBtn.addEventListener("click", async (evt) => {
      evt.stopPropagation();
      delBtn.disabled = true;
      try {
        const res = await sendRuntimeMessage({
          action: "DELETE_SINGLE_ITEM",
          tab: state.tab,
          item
        });
        if (res?.ok) {
          state.inspectorItems = state.inspectorItems.filter((it) => itemUniqueId(it) !== uid);
          setInspectorStatus("Item removido");
          renderInspectorList();
          fetchSummary();
        } else {
          delBtn.disabled = false;
          setInspectorStatus("Falha ao remover");
        }
      } catch {
        delBtn.disabled = false;
        setInspectorStatus("Erro ao remover");
      }
    });

    head.addEventListener("click", () => {
      state.inspectorExpandedKey = expanded ? null : uid;
      renderInspectorList();
    });

    head.append(info, delBtn);
    card.appendChild(head);

    if (expanded) {
      const detail = document.createElement("div");
      detail.className = "inspector-detail";

      const isEditable =
        (item.kind === "cookies" || item.kind === "localStorage" || item.kind === "sessionStorage") &&
        !item.truncated &&
        !isCurrentSiteProtected();

      const editor = document.createElement("textarea");
      editor.className = "inspector-editor";
      editor.spellcheck = false;
      editor.value = item.value ?? "";
      editor.readOnly = !isEditable;
      editor.addEventListener("click", (evt) => evt.stopPropagation());

      const foot = document.createElement("div");
      foot.className = "inspector-detail-foot";

      const metaLeft = document.createElement("span");
      metaLeft.textContent = item.truncated
        ? `Exibindo primeiros 4 KB de ${formatBytes(item.sizeBytes)} (somente leitura)`
        : item.path
          ? `Path: ${item.path}`
          : item.sizeBytes != null
            ? formatBytes(item.sizeBytes)
            : "";

      const actions = document.createElement("div");
      actions.className = "inspector-detail-actions";

      if (isEditable) {
        const saveBtn = document.createElement("button");
        saveBtn.type = "button";
        saveBtn.className = "link-btn";
        saveBtn.textContent = "Salvar";
        saveBtn.disabled = true;

        editor.addEventListener("input", () => {
          saveBtn.disabled = editor.value === (item.value ?? "");
        });

        saveBtn.addEventListener("click", async (evt) => {
          evt.stopPropagation();
          saveBtn.disabled = true;
          saveBtn.textContent = "Salvando…";
          const updated = { ...item, value: editor.value };
          try {
            const res = await sendRuntimeMessage({
              action: "SAVE_SINGLE_ITEM",
              tab: state.tab,
              item: updated
            });
            if (res?.ok) {
              item.value = editor.value;
              item.sizeBytes = editor.value.length;
              saveBtn.textContent = "Salvo!";
              setInspectorStatus("Alteração salva");
              setTimeout(() => { saveBtn.textContent = "Salvar"; }, 1200);
            } else {
              saveBtn.disabled = false;
              saveBtn.textContent = "Salvar";
              setInspectorStatus("Falha ao salvar");
            }
          } catch {
            saveBtn.disabled = false;
            saveBtn.textContent = "Salvar";
            setInspectorStatus("Erro ao salvar");
          }
        });

        actions.appendChild(saveBtn);
      }

      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "link-btn";
      copyBtn.textContent = "Copiar";
      copyBtn.addEventListener("click", async (evt) => {
        evt.stopPropagation();
        try {
          await navigator.clipboard.writeText(editor.value || "");
          copyBtn.textContent = "Copiado!";
          setTimeout(() => { copyBtn.textContent = "Copiar"; }, 1200);
        } catch {
          copyBtn.textContent = "Indisponível";
        }
      });

      actions.appendChild(copyBtn);
      foot.append(metaLeft, actions);
      detail.append(editor, foot);
      card.appendChild(detail);
    }

    frag.appendChild(card);
  }

  list.appendChild(frag);

  const remaining = filtered.length - visible.length;
  if (remaining > 0) {
    el["btn-inspector-more"].classList.remove("hidden");
    el["btn-inspector-more"].textContent = `Mostrar mais (+${remaining})`;
  } else {
    el["btn-inspector-more"].classList.add("hidden");
  }
}

async function loadInspectorItems() {
  if (!state.target?.supported) return;
  el["inspector-count-label"].textContent = "Carregando…";
  el["inspector-list"].textContent = "";
  el["btn-inspector-more"].classList.add("hidden");
  state.inspectorExpandedKey = null;
  state.inspectorVisibleLimit = INSPECTOR_PAGE_SIZE;

  try {
    const res = await sendRuntimeMessage({
      action: "INSPECT_ITEMS",
      tab: state.tab,
      includeSubdomains: getEffectiveSubdomains(),
      kind: state.inspectorKind
    });
    state.inspectorLoaded = true;
    state.inspectorItems = Array.isArray(res?.items) ? res.items : [];
    renderInspectorList();
  } catch {
    el["inspector-count-label"].textContent = "Erro ao carregar";
  }
}

function requestClean(categories, label) {
  if (!state.target?.supported || isCurrentSiteProtected() || !categories.length) return;
  state.previousView = state.settings.mode === "simples" ? "simple" : "advanced";
  state.pendingClean = { categories, label };

  if (!state.settings.confirmBeforeClean) {
    executePendingClean();
    return;
  }

  el["confirm-title"].textContent = `Limpar ${state.target.hostname}?`;
  const scopeLabel = getEffectiveSubdomains() ? `*.${state.target.baseDomain}` : state.target.hostname;
  el["confirm-desc"].textContent = `Os dados selecionados serão removidos de ${scopeLabel}. Você poderá ser deslogado deste site.`;

  const chips = el["confirm-chips"];
  chips.textContent = "";
  for (const id of categories) {
    const chip = document.createElement("span");
    chip.className = "metric-chip";
    chip.textContent = CATEGORY_MAP[id]?.shortLabel || id;
    chips.appendChild(chip);
  }

  showMainView("confirm");
}

async function executePendingClean() {
  if (!state.pendingClean || state.isCleaning) return;
  const { categories } = state.pendingClean;
  state.isCleaning = true;
  clearReloadCountdown();
  updateCleanButtonsState();

  el["results-status-badge"].textContent = "Limpando…";
  el["results-status-badge"].classList.add("running");
  el["results-timing"].textContent = "—";
  el["results-total"].textContent = "";
  el["results-list"].textContent = "";
  el["reload-bar"].classList.add("hidden");
  el["results-manual-actions"].classList.add("hidden");
  showMainView("results");

  try {
    const outcome = await sendRuntimeMessage({
      action: "CLEAN_SITE",
      tab: state.tab,
      categories,
      includeSubdomains: getEffectiveSubdomains(),
      allMatchingTabs: Boolean(state.settings.allMatchingTabs)
    });

    el["results-status-badge"].classList.remove("running");

    if (outcome?.blocked === "PROTECTED") {
      el["results-status-badge"].textContent = "Protegido";
      renderSiteCard();
      el["results-manual-actions"].classList.remove("hidden");
      return;
    }

    el["results-status-badge"].textContent = outcome?.success ? "Concluído" : "Erro";
    el["results-timing"].textContent = `${outcome?.durationMs ?? 0} ms`;
    el["results-total"].textContent = `${outcome?.totalItems ?? 0} item(ns)`;

    renderResultsList(outcome?.results || []);

    // Marca inspetor para recarregar na próxima abertura
    state.inspectorLoaded = false;
    fetchSummary();

    if (outcome?.success && state.settings.autoReload) {
      startAutoReload(2);
    } else {
      el["results-manual-actions"].classList.remove("hidden");
    }
  } catch {
    el["results-status-badge"].classList.remove("running");
    el["results-status-badge"].textContent = "Erro";
    el["results-manual-actions"].classList.remove("hidden");
  } finally {
    state.isCleaning = false;
    updateCleanButtonsState();
  }
}

function renderResultsList(results) {
  const list = el["results-list"];
  list.textContent = "";
  for (const item of results) {
    const li = document.createElement("li");
    li.className = "result-row";

    const left = document.createElement("div");
    left.className = "result-left";

    const glyph = document.createElement("span");
    const status = item.status === "error" ? "error" : item.status === "warn" ? "warn" : "success";
    glyph.className = `result-glyph ${status}`;
    glyph.textContent = status === "error" ? "✕" : status === "warn" ? "!" : "✓";

    const label = document.createElement("span");
    label.className = "result-label";
    label.textContent = item.label;

    left.append(glyph, label);

    const detail = document.createElement("span");
    detail.className = "result-detail";
    detail.textContent = item.detail;

    li.append(left, detail);
    list.appendChild(li);
  }
}

function startAutoReload(seconds) {
  clearReloadCountdown();
  let remaining = seconds;
  el["reload-bar"].classList.remove("hidden");
  el["results-manual-actions"].classList.add("hidden");
  el["reload-countdown-text"].textContent = `Recarregando em ${remaining}s…`;

  state.reloadTimer = setInterval(() => {
    remaining--;
    if (remaining <= 0) {
      clearReloadCountdown();
      reloadActiveTab();
    } else {
      el["reload-countdown-text"].textContent = `Recarregando em ${remaining}s…`;
    }
  }, 1000);
}

async function reloadActiveTab() {
  clearReloadCountdown();
  try {
    if (state.tab?.id != null) {
      await chrome.tabs.reload(state.tab.id, { bypassCache: true });
      window.close();
    }
  } catch {
    el["reload-bar"].classList.add("hidden");
    el["results-manual-actions"].classList.remove("hidden");
  }
}

function bindEvents() {
  // Alternância Simples / Avançado
  el["tab-mode-simples"].addEventListener("click", async () => {
    clearReloadCountdown();
    state.settings = await saveSettings({ mode: "simples" });
    el["view-confirm"].classList.add("hidden");
    el["view-results"].classList.add("hidden");
    renderModeTabs();
    renderSimpleView();
  });

  el["tab-mode-avancado"].addEventListener("click", async () => {
    clearReloadCountdown();
    state.settings = await saveSettings({ mode: "avancado" });
    el["view-confirm"].classList.add("hidden");
    el["view-results"].classList.add("hidden");
    renderModeTabs();
    renderCategoriesList();
    if (state.activeSubtab === "inspector" && !state.inspectorLoaded) {
      loadInspectorItems();
    }
    if (state.activeSubtab === "options") {
      renderOptionsPanel();
    }
  });

  // Proteção (Whitelist)
  const handleToggleShield = async () => {
    const key = getProtectionKey();
    if (!key) return;
    const { settings } = await toggleProtectedSite(key);
    state.settings = settings;
    renderSiteCard();
    renderOptionsPanel();
    if (state.inspectorLoaded) renderInspectorList();
  };
  el["btn-toggle-shield"].addEventListener("click", handleToggleShield);
  el["btn-unprotect-inline"].addEventListener("click", handleToggleShield);

  // Modo Simples — Presets
  el["preset-group"].addEventListener("click", async (evt) => {
    const btn = evt.target.closest(".pill-btn");
    if (!btn?.dataset.preset) return;
    state.settings = await saveSettings({ preset: btn.dataset.preset });
    renderSimpleView();
  });

  el["chk-simple-subdomains"].addEventListener("change", async () => {
    state.settings = await saveSettings({ includeSubdomains: el["chk-simple-subdomains"].checked });
    state.inspectorLoaded = false;
    renderSimpleView();
    renderOptionsPanel();
    fetchSummary();
  });

  el["chk-simple-reload"].addEventListener("change", async () => {
    state.settings = await saveSettings({ autoReload: el["chk-simple-reload"].checked });
    renderOptionsPanel();
  });

  el["btn-simple-clean"].addEventListener("click", () => {
    const preset = PRESETS[state.settings.preset] || PRESETS.all;
    requestClean(preset.categories, preset.buttonLabel);
  });

  // Modo Avançado — Sub-abas
  document.getElementById("advanced-subtabs").addEventListener("click", (evt) => {
    const btn = evt.target.closest(".subtab-btn");
    if (!btn?.dataset.subtab) return;
    switchSubtab(btn.dataset.subtab);
  });

  // Categorias: Tudo / Nada / Limpar
  el["btn-select-all-cats"].addEventListener("click", async () => {
    state.settings = await saveSettings({ selectedCategories: createDefaultCategoriesMap(true) });
    renderCategoriesList();
  });

  el["btn-select-none-cats"].addEventListener("click", async () => {
    state.settings = await saveSettings({ selectedCategories: createDefaultCategoriesMap(false) });
    renderCategoriesList();
  });

  el["btn-advanced-clean"].addEventListener("click", () => {
    const ids = getSelectedCategoryIds();
    requestClean(ids, `Limpar selecionados (${ids.length})`);
  });

  // Inspetor
  el["inspector-kind-tabs"].addEventListener("click", (evt) => {
    const btn = evt.target.closest(".pill-btn");
    if (!btn?.dataset.kind) return;
    state.inspectorKind = btn.dataset.kind;
    for (const b of el["inspector-kind-tabs"].querySelectorAll(".pill-btn")) {
      b.classList.toggle("active", b === btn);
    }
    loadInspectorItems();
  });

  el["inspector-search"].addEventListener("input", () => {
    state.inspectorVisibleLimit = INSPECTOR_PAGE_SIZE;
    renderInspectorList();
  });

  el["btn-inspector-refresh"].addEventListener("click", () => {
    loadInspectorItems();
  });

  el["btn-inspector-more"].addEventListener("click", () => {
    state.inspectorVisibleLimit += INSPECTOR_PAGE_SIZE;
    renderInspectorList();
  });

  el["btn-inspector-delete-filtered"].addEventListener("click", async () => {
    if (isCurrentSiteProtected()) return;
    const filtered = getFilteredInspectorItems();
    if (!filtered.length) return;

    el["btn-inspector-delete-filtered"].disabled = true;
    try {
      const res = await sendRuntimeMessage({
        action: "DELETE_FILTERED_ITEMS",
        tab: state.tab,
        items: filtered
      });
      const removedIds = new Set(filtered.map(itemUniqueId));
      state.inspectorItems = state.inspectorItems.filter((it) => !removedIds.has(itemUniqueId(it)));
      setInspectorStatus(`${res?.removed ?? filtered.length} removido(s)`);
      renderInspectorList();
      fetchSummary();
    } catch {
      setInspectorStatus("Erro ao apagar lote");
      renderInspectorList();
    }
  });

  // Cookies JSON Exportar / Copiar / Importar
  el["btn-cookies-export"].addEventListener("click", async () => {
    try {
      const res = await sendRuntimeMessage({
        action: "EXPORT_COOKIES_JSON",
        tab: state.tab,
        includeSubdomains: getEffectiveSubdomains()
      });
      if (!res?.ok) {
        setInspectorStatus("Erro ao exportar");
        return;
      }
      const json = JSON.stringify(res.cookies || [], null, 2);
      const blob = new Blob([json], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `limpasites-cookies-${(state.target?.hostname || "site").replace(/[^a-z0-9.-]/gi, "_")}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setInspectorStatus(`${res.count} exportado(s)`);
    } catch {
      setInspectorStatus("Erro ao exportar");
    }
  });

  el["btn-cookies-copy-json"].addEventListener("click", async () => {
    try {
      const res = await sendRuntimeMessage({
        action: "EXPORT_COOKIES_JSON",
        tab: state.tab,
        includeSubdomains: getEffectiveSubdomains()
      });
      if (!res?.ok) {
        setInspectorStatus("Erro ao copiar JSON");
        return;
      }
      const json = JSON.stringify(res.cookies || [], null, 2);
      await navigator.clipboard.writeText(json);
      setInspectorStatus(`${res.count} copiado(s)`);
    } catch {
      setInspectorStatus("Clipboard indisponível");
    }
  });

  el["btn-cookies-toggle-import"].addEventListener("click", () => {
    el["cookies-import-panel"].classList.toggle("hidden");
  });

  el["btn-cookies-import-cancel"].addEventListener("click", () => {
    el["cookies-import-panel"].classList.add("hidden");
    el["cookies-import-text"].value = "";
  });

  el["cookies-import-file"].addEventListener("change", async (evt) => {
    const file = evt.target.files?.[0];
    if (!file) return;
    try {
      el["cookies-import-text"].value = await file.text();
    } catch {
      setInspectorStatus("Erro ao ler arquivo");
    }
    evt.target.value = "";
  });

  el["btn-cookies-import-apply"].addEventListener("click", async () => {
    const rawJson = (el["cookies-import-text"].value || "").trim();
    if (!rawJson) {
      setInspectorStatus("Cole ou escolha um JSON");
      return;
    }
    el["btn-cookies-import-apply"].disabled = true;
    try {
      const res = await sendRuntimeMessage({
        action: "IMPORT_COOKIES_JSON",
        tab: state.tab,
        rawJson
      });
      if (res?.ok) {
        el["cookies-import-panel"].classList.add("hidden");
        el["cookies-import-text"].value = "";
        setInspectorStatus(`${res.imported}/${res.total} importado(s)`);
        await loadInspectorItems();
        fetchSummary();
      } else {
        setInspectorStatus(res?.error || "JSON inválido");
      }
    } catch {
      setInspectorStatus("Erro ao importar");
    } finally {
      el["btn-cookies-import-apply"].disabled = false;
    }
  });

  // Opções
  const bindOption = (elem, key, reloadSummary = false) => {
    elem.addEventListener("change", async () => {
      state.settings = await saveSettings({ [key]: elem.checked });
      if (reloadSummary) {
        state.inspectorLoaded = false;
        renderSimpleView();
        fetchSummary();
      }
    });
  };
  bindOption(el["opt-include-subdomains"], "includeSubdomains", true);
  bindOption(el["opt-all-tabs"], "allMatchingTabs");
  bindOption(el["opt-auto-reload"], "autoReload");
  bindOption(el["opt-confirm"], "confirmBeforeClean");
  bindOption(el["opt-notification"], "showNotification");
  bindOption(el["opt-badge"], "showBadge");

  // Auto-limpeza ao fechar aba
  el["autoclean-mode-group"].addEventListener("click", async (evt) => {
    const btn = evt.target.closest(".pill-btn");
    if (!btn?.dataset.acMode) return;
    state.settings = await saveSettings({ autoCleanMode: btn.dataset.acMode });
    renderOptionsPanel();
  });

  el["opt-autoclean-delay"].addEventListener("change", async () => {
    state.settings = await saveSettings({ autoCleanDelaySec: Number(el["opt-autoclean-delay"].value) });
  });

  el["opt-autoclean-preset"].addEventListener("change", async () => {
    state.settings = await saveSettings({ autoCleanPreset: el["opt-autoclean-preset"].value });
  });

  el["btn-autoclean-toggle-current"].addEventListener("click", async () => {
    const key = getProtectionKey();
    if (!key) return;
    const { settings } = await toggleAutoCleanDomain(key);
    state.settings = settings;
    renderOptionsPanel();
  });

  // Manutenção — restaurar overrides de permissões
  el["btn-clear-perm-overrides"].addEventListener("click", async () => {
    el["btn-clear-perm-overrides"].disabled = true;
    try {
      const res = await sendRuntimeMessage({ action: "CLEAR_PERMISSION_OVERRIDES" });
      el["maintenance-status"].textContent = res?.ok ? "Overrides limpos" : "Falha";
      fetchSummary();
    } catch {
      el["maintenance-status"].textContent = "Erro";
    } finally {
      el["btn-clear-perm-overrides"].disabled = false;
      setTimeout(() => { el["maintenance-status"].textContent = ""; }, 2400);
    }
  });

  // Confirmação
  el["btn-confirm-cancel"].addEventListener("click", () => {
    state.pendingClean = null;
    showMainView(state.previousView);
  });
  el["btn-confirm-proceed"].addEventListener("click", () => {
    executePendingClean();
  });

  // Resultados
  el["btn-reload-cancel"].addEventListener("click", () => {
    clearReloadCountdown();
    el["reload-bar"].classList.add("hidden");
    el["results-manual-actions"].classList.remove("hidden");
  });
  el["btn-reload-now"].addEventListener("click", reloadActiveTab);
  el["btn-results-reload"].addEventListener("click", reloadActiveTab);
  el["btn-results-back"].addEventListener("click", () => {
    clearReloadCountdown();
    showMainView(state.settings.mode === "simples" ? "simple" : "advanced");
  });
}

async function init() {
  cacheElements();
  bindEvents();

  const [settings, tabs] = await Promise.all([
    getSettings(),
    chrome.tabs.query({ active: true, currentWindow: true })
  ]);

  state.settings = settings;
  state.tab = tabs?.[0] || null;
  state.target = parseTabTarget(state.tab?.url || "");

  renderSiteCard();
  renderModeTabs();

  if (!state.target.supported) {
    showMainView("unsupported");
    return;
  }

  renderSimpleView();
  renderCategoriesList();
  renderOptionsPanel();
  switchSubtab(state.activeSubtab);

  // Carrega resumo sem travar a abertura instantânea do popup
  fetchSummary();
}

document.addEventListener("DOMContentLoaded", init);
