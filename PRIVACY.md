# Política de Privacidade — LimpaSites

*Última atualização: 25 de dezembro de 2026*

O **LimpaSites** é uma extensão de código aberto para navegadores Chromium (Manifest V3) projetada para limpar e gerenciar dados locais de sites com total privacidade.

## Coleta e transmissão de dados

O LimpaSites **não coleta, não armazena em servidores, não compartilha e não transmite** nenhum dado pessoal, histórico de navegação, cookies, tokens ou métricas de uso.

- Zero telemetria, analytics ou rastreamento.
- Zero servidores externos ou requisições de rede.
- Zero anúncios ou SDKs de terceiros.

## Processamento 100% local

Toda leitura, edição, importação/exportação em JSON e remoção de dados acontece **exclusivamente no navegador do usuário**, sob ação manual ou regra configurada explicitamente pelo próprio usuário (como a auto-limpeza opcional ao fechar abas).

## Armazenamento local da extensão

- **`chrome.storage.local`:** guarda apenas suas preferências de interface, lista de sites protegidos (whitelist) e lista opcional de domínios para auto-limpeza.
- **`chrome.storage.session`:** guarda temporariamente, apenas enquanto o navegador está aberto, o mapeamento de abas para suportar a auto-limpeza ao fechar abas.

## Permissões do navegador

Todas as permissões declaradas no `manifest.json` são utilizadas exclusivamente para executar as funcionalidades descritas no [README.md](README.md) (seção *Permissões do manifest.json*). Scripts injetados nas páginas validam `window.location.hostname` em cada frame antes de qualquer ação, evitando acesso a iframes de terceiros.

## Código aberto e contato

O código-fonte integral está disponível neste repositório sob licença [MIT](LICENSE) e pode ser auditado livremente. Para dúvidas ou sugestões, abra uma *issue* no repositório oficial no GitHub.
