# EuRobô.IA para Paperclip

Aplicação local para navegar por empresas, projetos e tarefas. Esta distribuição instala o [Paperclip](https://github.com/paperclipai/paperclip) `2026.1117.0` e aplica as personalizações EuRobô.IA em um checkout próprio.

- Marca EuRobô.IA na interface e no app web, com o símbolo branco na barra lateral.
- Página inicial por empresa e atalho **Painel** na navegação desktop e móvel. Use `Nome da empresa · Nome do projeto` nos títulos para agrupar projetos. Projetos sem prefixo aparecem em **Outras frentes**.
- Filtros por busca e situação, contagem por projeto, gaveta de tarefas e links de volta ao Paperclip.
- Compositor opcional para abrir ou vincular threads locais do Codex, enviar um comando e exibir a resposta na tarefa.

## Instalar e iniciar

Requer Node.js 24.11 ou mais recente, npm e uma plataforma compatível com o PostgreSQL embarcado do Paperclip. A instância usa um diretório próprio `.eurobo-data/` no checkout.

```sh
npm install --legacy-peer-deps --ignore-scripts --no-audit --no-fund
npm run build
npm run check
npm start
```

Abra [http://127.0.0.1:3101/](http://127.0.0.1:3101/). Na primeira abertura, configure uma organização pelo fluxo do Paperclip. Para experimentar o painel, crie um projeto com o título `Empresa Exemplo · Operações` e uma tarefa nesse projeto. Acesse **Painel** no menu. Projetos aparecem quando têm tarefas disponíveis.

`EUROBO_PORT` controla a porta HTTP e `EUROBO_DB_PORT` a porta do banco embarcado. O arquivo [env.example](env.example) mostra os padrões. Para usar outras portas:

```sh
EUROBO_PORT=3110 EUROBO_DB_PORT=54349 npm start
```

O serviço é local e de usuário único. Execute em loopback, no Mac ou no host onde você usa o Paperclip. A distribuição não contém banco inicial, contas, tarefas, conversas ou IDs de instalações.

## Compositor do Codex

O painel funciona sem o plugin. A integração abaixo exige um CLI Codex compatível com `app-server` e `queue`, a instalação local do Codex no mesmo usuário do serviço e uma pasta de trabalho explícita.

1. Inicie a instância e crie a organização. Consulte `GET /api/companies` na instância local para obter o ID.
2. Crie `plugins/codex-threads/config.local.json` a partir de [config.example.json](plugins/codex-threads/config.example.json). Informe o ID, o executável no PATH ou caminho absoluto e os diretórios absolutos. Use um diretório de estado novo para o plugin. Só ative `enabled` em uma instância local de usuário único.
3. Com a instância ligada, rode:
   ```sh
   ./node_modules/.bin/paperclipai plugin install ./plugins/codex-threads --local --data-dir .eurobo-data --api-base http://127.0.0.1:3101
   ```
4. Reabra uma tarefa da organização configurada. O compositor permite começar uma thread ou escolher um vínculo. Para aproveitar vínculos que você já conhece, preencha `references` no arquivo local com o formato `{"<UUID_da_tarefa>":["<UUID_da_thread>"]}`.

O plugin registra os seus envios num banco local próprio. Em uma entrega de estado incerto, confira o destino antes de reenviar. O retorno depende do histórico e do protocolo do Codex local. Deixe `desktopControlSocket` com valor `null` para usar a fila do CLI. A inicialização direta de uma entrada enfileirada só é compatível com versões do Desktop que ofereçam o socket local correspondente. Não compartilhe a instância que executa comandos do Codex.

## Fixar no Dock do macOS

Abra a instância local no Safari e escolha **Arquivo → Adicionar ao Dock**. Dê ao atalho o nome `EuRobô.IA`. Se precisar selecionar o ícone, escolha [logo.png](overlay/eurobo-local/logo.png) na janela do Safari ou nos ajustes gerais do app web. A abertura depende do serviço local iniciado com `npm start`.

## Origem e licença

O código em `overlay/` e `plugins/` mantém as personalizações locais separadas dos pacotes do Paperclip. O script de build verifica a versão e o HTML base, prepara o Postgres embarcado e aplica a interface. O Paperclip é distribuído sob a licença MIT. Consulte [LICENSE](LICENSE) e [ATTRIBUTION.md](ATTRIBUTION.md).
