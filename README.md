<div align="center">
  <img src="assets/icon.svg" width="76" height="76" alt="LimpaSites" />
  <h1>LimpaSites</h1>
  <p>Limpeza total e controle granular de dados por site para navegadores Chromium.</p>
  <p>
    <img alt="Manifest V3" src="https://img.shields.io/badge/Manifest-V3-111318?style=flat-square" />
    <img alt="Versão" src="https://img.shields.io/badge/versão-1.0.0-3b82f6?style=flat-square" />
    <img alt="Zero dependências" src="https://img.shields.io/badge/deps-zero-30a46c?style=flat-square" />
    <img alt="Licença MIT" src="https://img.shields.io/badge/licença-MIT-6c7585?style=flat-square" />
  </p>
  <p>
    <a href="#recursos">Recursos</a> ·
    <a href="#camadas-de-limpeza">Camadas</a> ·
    <a href="#instalação">Instalação</a> ·
    <a href="#permissões">Permissões</a> ·
    <a href="#desenvolvimento">Desenvolvimento</a>
  </p>
</div>

<br />

## Recursos

| Recurso | Como funciona |
| :--- | :--- |
| **Modo Simples** | Limpeza em um clique com presets prontos (`Tudo`, `Só Cookies` e `Sessão & Cache`), opção de subdomínios e recarga sem cache. |
| **Modo Avançado** | Controle individual das 10 camadas com contadores ao vivo, confirmação opcional e relatório detalhado com tempo em `ms`. |
| **Inspetor & Editor JSON** | Lista, busca, edição inline (cookies e storages ≤ 4 KB), remoção individual ou em lote, além de exportar, copiar e importar cookies em JSON sem truncamento. |
| **Auto-limpeza ao fechar aba** | Modos `Off`, `Lista` ou `Todos`, atraso configurável (`0s` a `60s`) e preset dedicado. Cancela automaticamente se você reabrir o site. |
| **Whitelist (Proteção)** | Botão de escudo no cabeçalho protege domínios importantes contra limpeza por popup, atalho, menu de contexto ou auto-limpeza. |
| **Atalho global & Menu** | Acione sem abrir o popup com <kbd>Alt</kbd> + <kbd>Shift</kbd> + <kbd>L</kbd> ou pelo menu de contexto da página. |

- **Leve por padrão** — JavaScript puro em ES modules, CSS sem frameworks ou fontes externas, carregamento sob demanda e paginação no inspetor para rodar rápido em qualquer hardware.
- **Isolamento seguro** — Scripts injetados validam `window.location.hostname` em cada frame antes de limpar, ignorando iframes de terceiros.
- **Cookies modernos** — Suporte completo a subdomínios, janelas anônimas (`storeId`) e cookies particionados (CHIPS).
- **Feedback discreto** — Badge colorido por 3 segundos no ícone e notificação nativa opcional (fecha em 4 segundos).

---

## Camadas de limpeza

| # | Camada | O que é removido |
| :-: | :--- | :--- |
| 1 | **Cookies** | Cookies da URL, `hostname`, `baseDomain`, subdomínios, `storeId` e particionados (`partitionKey`). |
| 2 | **Local Storage** | Armazenamento persistente do origin nas abas compatíveis e via `browsingData`. |
| 3 | **Session Storage** | Dados temporários da aba ativa e, opcionalmente, das abas irmãs do mesmo domínio. |
| 4 | **IndexedDB** | Bancos locais via `indexedDB.databases()` (timeout de `800 ms` por banco bloqueado) e `browsingData`. |
| 5 | **Cache & Cache Storage** | Caches de janela/Service Worker e cache HTTP do origin. |
| 6 | **Service Workers** | Desregistro imediato de workers ativos para o origin. |
| 7 | **OPFS / File Systems** | Remoção recursiva no Origin Private File System, `fileSystems` e fallback de `webSQL`. |
| 8 | **Histórico do site** | URLs visitadas filtradas estritamente pelo domínio/subdomínio selecionado. |
| 9 | **Downloads do site** | Apenas registros do histórico de downloads oriundos do domínio. |
| 10 | **Permissões do site** | Reseta notificações, localização, câmera, microfone, pop-ups e downloads automáticos personalizados. |

> [!NOTE]
> **Segurança e preservação:** `downloads.erase` remove apenas o registro do histórico (seus arquivos no disco nunca são apagados), iframes de terceiros não são tocados e o reset de permissões atua somente via `set()` por pattern — sem nunca chamar `clear({})` global durante uma limpeza por site.

---

## Instalação

Compatível com **Chrome**, **Edge**, **Brave**, **Opera** e **Vivaldi** — sem build nem dependências:

1. Clone ou baixe este repositório.
2. Abra a página de extensões (`chrome://extensions`, `edge://extensions` ou `brave://extensions`).
3. Ative o **Modo do desenvolvedor** e clique em **Carregar sem compactação** (*Load unpacked*).
4. Selecione a pasta raiz `LimpaSites/` (onde fica o `manifest.json`) e fixe o ícone na barra.

> [!TIP]
> Para alterar o atalho global <kbd>Alt</kbd> + <kbd>Shift</kbd> + <kbd>L</kbd>, acesse `chrome://extensions/shortcuts`.

---

## Referência técnica

<details>
<summary><strong>Estrutura do projeto</strong></summary>

<br />

```text
LimpaSites/
├── manifest.json                 # Manifest V3 (ES module worker e atalho)
├── package.json                  # Scripts de teste e ícones (zero dependências)
├── LICENSE                       # Licença MIT
├── PRIVACY.md                    # Política de Privacidade (100% local)
├── assets/
│   ├── icon.svg                  # Ícone vetorial mestre
│   └── icons/                    # PNGs (16, 32, 48 e 128 px)
├── scripts/
│   └── generate_icons.py         # Gerador Pillow com supersampling 4x
├── src/
│   ├── background/
│   │   └── service-worker.js     # Auto-limpeza, menu de contexto, atalho, badge e mensagens
│   ├── core/
│   │   ├── constants.js          # Categorias (10), permissões, presets e TLDs compostos
│   │   ├── domain.js             # Funções puras de domínio, URL, cookies e origins
│   │   ├── settings.js           # Persistência, whitelist e lista de auto-limpeza
│   │   ├── cleaner.js            # Engine de limpeza em 10 camadas
│   │   └── inspector.js          # Inspetor sob demanda, editor inline e JSON
│   └── popup/
│       ├── popup.html            # Interface das views (Simples, Avançado, Inspetor, Opções)
│       ├── popup.css             # Estilos escuros leves em CSS puro
│       └── popup.js              # Controlador vanilla ES module
└── tests/
    ├── domain.test.mjs           # Testes unitários de domínio, TLDs, cookies e origins
    └── cleaner.test.mjs          # Testes com mock completo das APIs chrome.*
```

</details>

<a id="permissões"></a>
<details>
<summary><strong>Permissões do manifest.json (12)</strong></summary>

<br />

| Permissão | Finalidade |
| :--- | :--- |
| `cookies` | Inspecionar, editar, importar/exportar JSON e remover cookies por domínio, subdomínio, `storeId` e `partitionKey`. |
| `browsingData` | Limpar por origin: cookies, `localStorage`, `IndexedDB`, cache HTTP, `Cache Storage`, `Service Workers`, `fileSystems` e `webSQL`. |
| `activeTab` | Ler metadados da aba ativa quando o popup é aberto. |
| `tabs` | Identificar abas irmãs do mesmo site, detectar fechamento de abas e recarregar com `bypassCache`. |
| `scripting` | Executar limpeza in-page validada por hostname e leitura/edição no inspetor. |
| `history` | Apagar entradas do histórico apenas do domínio/subdomínio selecionado. |
| `downloads` | Remover apenas registros do histórico de downloads do domínio (arquivos permanecem no disco). |
| `contentSettings` | Resetar permissões personalizadas do site para o padrão do navegador. |
| `alarms` | Executar a auto-limpeza ao fechar aba mesmo se o service worker entrar em inatividade. |
| `storage` | Persistir preferências, whitelist, lista de auto-limpeza e cache de sessão de abas. |
| `notifications` | Exibir resumo opcional (ou aviso de site protegido em ações rápidas). |
| `contextMenus` | Adicionar atalhos de clique direito na página. |
| `<all_urls>` | Necessária para que `cookies` e `scripting` atuem em qualquer site escolhido pelo usuário. |

</details>

---

## Desenvolvimento

```bash
# Testes unitários (Node 18+, sem dependências)
npm test

# Regerar ícones PNG (requer Pillow)
npm run icons
```

---

<div align="center">
  <sub>Distribuído sob licença <a href="LICENSE">MIT</a> · <a href="PRIVACY.md">Política de Privacidade</a>.</sub>
</div>
