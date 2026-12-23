# CLAUDE.md — Contexto do projeto gpprh/api

## Stack
- **Node.js / Express** — API REST em `\\192.168.0.99\gpprh\api\src`
- **MySQL** (`poolGlobal`) — banco `global` em `10.10.10.99`
- **SQL Server** (mssql) — banco GIPP/Protheus em `10.10.10.51`
- **Oracle** (oracledb Thick mode) — ERP Consinco em `10.10.10.191:1521/orcl`
- **Docker Compose** — 3 containers no servidor `192.168.0.99` (ver **Deploy** abaixo)
- **URL produção** — `https://vagas.gpprh.com.br/api/v1/global/`

## Deploy

⚠️ Desde **2026-08-06** quem atende a produção são **containers Docker**. O PM2 **do host** (`api-gpprh`, `ws-gpprh`, `front-gpprh`) foi parado nessa data — `pm2 restart api-gpprh` no host **não surte efeito nenhum**.

Compose project `api`, em `/home/administrador/Documents/gpprh/api` (Ubuntu 24.04, Docker 29.1.3, Compose v2.40.3). Todas as portas são publicadas **só no loopback** — quem alcança os containers é o Apache do próprio host.

| Container | Porta (host) | Papel | Dockerfile |
|---|---|---|---|
| `api-gipp-enterprises` | `127.0.0.1:4002` | Backend interno (GTPP, EPP, GAPP, GIPP-RH, Protheus, chat) | `Dockerfile.internal` |
| `ws-gipp-enterprises` | `127.0.0.1:4011` → `4001` no container | WebSocket (mesma imagem do interno, só o comando muda) | `Dockerfile.internal` |
| `api-gpprh` | `127.0.0.1:4010` | Backend público (site de vagas / candidatos) | `Dockerfile.public` |

**Aplicar mudança de código:** `docker compose build && docker compose up -d` no diretório acima.

**Diagnosticar:** `docker compose ps` / `docker compose logs -f <serviço>` — nunca `pm2 list` no host.

### PM2 ainda existe — dentro do container interno
O `Dockerfile.internal` roda `pm2-runtime start ecosystem.docker.config.js`, que sobe `src/server.internal.js` em **cluster com 2 instâncias**. Motivo: o cluster mode compartilha uma porta única, que é como o Apache enxerga o upstream. São dois arquivos ecosystem e só um está vivo:

| Arquivo | Onde roda | Status |
|---|---|---|
| `ecosystem.config.js` (raiz) | PM2 do host | **morto** — histórico |
| `ecosystem.docker.config.js` | `pm2-runtime` no container | **ativo — não apagar** |

### Detalhes que só funcionam dentro do Compose
- A porta do WebSocket é **hardcoded 4001** em `src/websocket/websocketServer.js` — só funciona pelo mapeamento `4011:4001`.
- `WS_EMIT_URL` resolve `ws-gipp-enterprises` **por nome de container** na rede `api_default`.
- `MYSQL_HOST=host.docker.internal` — o MySQL do banco `gpprh` está no host, não no container.
- Oracle Instant Client é **bind mount** de `/opt/oracle/instantclient_19_27` (não embutido na imagem); sem `LD_LIBRARY_PATH` → `DPI-1047`.
- Os pares de segredo JWT são **diferentes** entre interno e público (`INTERNAL_JWT_*` / `PUBLIC_JWT_*` no `.env`): é isso que impede um token de candidato de ser verificável no lado interno.

## Autenticação
- **Apenas via cookie HttpOnly** (`accessToken`, `refreshToken`, `userRole`)
- ⚠️ NÃO modificar `auth.middleware.js`, `auth-session.service.js` nem `auth.controller.js` para adicionar Bearer token

## Regras de desenvolvimento

### ⚠️ Stored Procedures SQL Server — regra obrigatória
Antes de chamar qualquer stored procedure via `.execute('sp_nome')`, **sempre verificar os parâmetros reais da procedure** antes de escrever o código.

Nunca inferir nomes de parâmetros a partir de:
- Mensagens de erro do SQL Server (indicam apenas o que *faltou*, não todos os parâmetros)
- Nomes de variáveis no código Node.js existente
- Convenção ou suposição

**Procedimento correto:**
1. Pedir ao usuário: `EXEC sp_helptext 'nome_da_procedure'`
2. Ler todos os parâmetros (`@nome tipo`)
3. Só então escrever os `.input('nome', sql.Tipo, valor)` — o nome no `.input()` deve ser idêntico ao `@nome` da SP (sem o `@`)

**Exemplo do erro que motivou essa regra (2026-06-09):**
```
"Procedure 'sp_update_gipp_rh_compensation' expects parameter '@user_branch', which was not supplied."
```
O código tinha `.input('branch_code', ...)`. A correção foi feita sem ver a SP completa — apenas trocou `branch_code` por `user_branch` baseado na mensagem de erro, sem confirmar os demais parâmetros.

### ⚠️ Rate limiting — a chave é o usuário, não o IP

Duas camadas **mutuamente exclusivas** em `app.factory` (ver cabeçalho de
`rate-limit.middleware.js`):

| Camada | Quem conta | Chave | Cota / 15 min |
|---|---|---|---|
| `apiLimiter` | só quem **não** tem sessão | IP | 2000 |
| `userLimiter` | só quem **tem** sessão | `_user.id` do token | 1000 |

Não volte a chavear rota autenticada por IP: era isso que fazia o uso de uma
pessoa devolver 429 para todas as outras atrás do mesmo endereço (NAT do app
mobile, terminal compartilhado). ⚠️ O `trust proxy` **estava errado** e foi corrigido em 15/09/2026. A cadeia
tem DOIS saltos (Apache do 10.10.10.99 → Apache do 192 na :4090 → container),
e `trust proxy = 1` fazia `req.ip` devolver `10.10.10.99` para todos — ou seja,
todo limiter por IP num balde único. Agora a confiança é por ENDEREÇO
(`app.factory.js`), o que cobre as duas cadeias e continua não-spoofável.

O teste antigo ("forjei o header e o balde não mudou") não provava segurança:
era indistinguível de "o balde é sempre o mesmo". Descoberto porque as telas do
MIEPP gravaram todas o mesmo `last_ip`.

No login são duas camadas também: `loginLimiter` (IP + username, 10 falhas) e
`loginIpLimiter` (IP, 50 falhas). Chavear login só por username permitiria
trancar a conta de um colega de fora.

O contador é **por processo** (store em memória, 2 instâncias no cluster), então
o limite real fica entre 1x e 2x. Store compartilhado exigiria Redis.

### ⚠️ Trilha de auditoria da jornada (GIPP) — SESSION_CONTEXT

Toda escrita em `GIPP.dbo.cf_work_schedules` dispara
`trg_cf_work_schedules_status_history`, que descobre o responsável lendo
`SESSION_CONTEXT` — não recebe parâmetro. **Qualquer novo caminho que insira em
`cf_work_schedules` ou mude `id_status_fk` precisa carimbar o contexto**, senão o
evento nasce como `change_source = 'DIRECT_DATABASE'` com usuário nulo.

Use `infra/sqlserver/session-context`:

```js
const request = pool.request().input(/* params da operação */);

bindContext(request, actor, {
    source: CHANGE_SOURCE.BACKEND,       // origem genérica é recusada
    reason: CHANGE_REASON.APPROVED_BY_MANAGER,
});

await request.query(withAuditContext(query, { captureRowCount: true }));
```

- O `actor` sai **sempre** de `toAuditActor(req.user)` (`utils/audit-actor`) — nunca do body.
- Contexto e operação vão no **mesmo batch**: é o que garante a mesma conexão física.
- **Não** envolva `prc_insert_cf_time_records` nem `pcr_process_work_schedules` em
  `sql.Transaction` — elas dão ROLLBACK interno e o COMMIT do Node estoura 3902.
- Com `captureRowCount`, leia a contagem em `recordset[0].affected_rows`;
  `rowsAffected[0]` passa a ser o do primeiro `sp_set_session_context` do batch.
- Matrícula e filial são **VARCHAR com zeros à esquerda** (`'002351'`, `'0202'`) — nunca converter para número.

Detalhes, rotas cobertas e roteiro de validação manual: [`docs/gipp-auditoria-jornada.md`](docs/gipp-auditoria-jornada.md).

---

## Módulos principais
- **EPP** (Encomendas por Pedido) — produtos, menus, pedidos, log_sales, estoque
- **GTPP** (Gestão de Tarefas) — tarefas, itens, usuários, histórico, score
- **GIPP-RH** — compensações, beneficiários, recibos de pagamento
- **BPPP** (Busca de Preço) — consulta de preço/estoque no Consinco (somente leitura)
- **ACPP** (Análise Comercial) — venda, lucratividade, preço/margem, concorrência e estoque no Consinco (somente leitura; base do assistente virtual do comercial)
- **miepp** (Mídia Interna e Externa) — mídia indoor digital: telas, playlists, agendamento, comandos remotos
- **Auth** — login/logout/me via cookie

### ⚠️ miepp — três autenticações que não se misturam

O painel usa a sessão por cookie de sempre. As telas (player Android) usam
`Authorization: Bearer` num middleware **próprio**
(`miepp-device-auth.middleware.js`) — **não** mexa no `auth.middleware` para
acomodá-las; a proibição da seção Autenticação continua valendo. A entrega de
mídia (`/miepp/media/:uuid/file`) não usa nenhum dos dois: é autorizada por
assinatura HMAC na query.

O acesso ao módulo é ter linha ativa em `miepp_users` (papel
`admin`/`editor`/`viewer`), **não** uma permissão do `canAny`. `miepp_users` é
tabela de papel, não de identidade — o vínculo com a sessão é `global_user_id`.

Rotas `/miepp/device/*` e a de mídia ficam **fora** do `apiLimiter` e são
contadas por dispositivo (`deviceLimiter`): sem sessão elas cairiam no balde de
IP, e as telas de uma mesma loja derrubariam umas às outras.

Detalhes, regra de resolução de playlist e pontas soltas:
[`docs/miepp.md`](docs/miepp.md). DDL: `GIPP-SQL/miepp-deploy.sql` (fora do repo).

### ⚠️ CPPP (ponto Control iD) — o espelho do relógio é imutável

`cppp_afd_records` é o AFD do relógio REP-C (registro fiscal, Portaria 671):
**só INSERT**. O banco recusa UPDATE/DELETE por trigger e um teste falha se
aparecer código escrevendo nela. Também **não existe rota de escrita contra o
relógio** — o cliente só conhece `login`, `get_afd` e `logout`. Correção de
marcação é linha em `cppp_punch_adjustments`, que só se cancela, nunca se apaga.

- Quem coleta é só o worker `cppp-afd-collector` (app PM2, `instances: 1`);
  a rota da tela só enfileira. A API fala com o relógio apenas no "testar
  conexão" do cadastro (login + logout).
- Relógios são cadastrados pela tela, cada um com seu IP; login/senha é um só,
  no `.env` (`CPPP_DEVICE_LOGIN`/`CPPP_DEVICE_PASSWORD`). O IP é restrito a IP
  literal de rede interna — o servidor manda a senha compartilhada para ele.
- Toda chamada ao relógio abre e fecha sessão (login → operação → logout); o
  login expira, nunca reaproveitar sessão.
- O campo "CPF" do AFD deste relógio guarda **CPF ou PIS** — validar pelos dois
  dígitos (`domain/cppp/cpf.rules.js`), nunca descartar "CPF inválido".
- Anexo de ajuste (atestado) é dado de saúde: o módulo `CPPP` não sai pela rota
  genérica `/files/:fileId` (`RESTRICTED_MODULES` no `files.controller`).

Detalhes, decisões e pontas soltas: [`docs/cppp.md`](docs/cppp.md). DDL:
`GIPP-SQL/cppp-deploy.sql` (fora do repo).

### ⚠️ REPP (reserva de espaços) — consulta pública, mascaramento no backend

`GET /spaces` e `GET /spaces/bookings[/:id]` são **públicos**
(`optional-auth.middleware`, nunca 401). Quem não administra o espaço nem criou
a reserva recebe só espaço, data, horário e status: a consulta mascarada **não
lê** as colunas sensíveis, e as chaves não existem na resposta. Não "simplificar"
para uma query só com campos apagados depois.

- Administrador do espaço = linha em `re_space_admins` (não é `_permissions`);
  dono do sistema = `SYSTEM_OWNER`.
- Não-admin cria `pending`; criador que troca data/horário volta para `pending`.
  Pendente ocupa o horário.
- Conflito só se checa dentro de `runLocked` (`FOR UPDATE` na linha do espaço).
- Aviso (`re_notifications`) é gravado na MESMA transação da ação e o GET **não**
  consome (ler e confirmar com `PATCH /notifications/read`) — o oposto do
  `gt_notify` do GTPP, de propósito. O `repp:event` leva o mesmo `id`.
- Lembrete (`reminder_minutes`) só dispara pelo worker `repp-reminder` (app PM2,
  `instances: 1`) — nunca pôr laço de intervalo na API, que roda em cluster de 2.

Detalhes: [`docs/repp.md`](docs/repp.md). DDL: `GIPP-SQL/re-reserva-espacos-deploy.sql`,
`GIPP-SQL/re-notificacoes-deploy.sql` e `GIPP-SQL/re-lembrete-deploy.sql`.

### ⚠️ ACPP (análise comercial) — pool Oracle próprio e trava srvora01

- Lucratividade é o `vlrlucratividadeliq` do DW com os critérios do relatório
  16127 (`domain/acpp/acpp.constants.js`) — não inventar fórmula. O DW só tem
  até ontem; hoje vem da base produção, somado na mesma chave.
- O ACPP **não** usa o `oracleQuery` compartilhado: tem pool próprio
  (`createOraclePool`) para não tirar conexão do BPPP, e cada
  consulta confere `SERVER_HOST` = `srvora01` (o `srvora02` tem dados antigos e
  responde sem erro). Ver `repositories/oracle/acpp.oracle.connection.js`.
- São **duas filas** (`lane`): `slow` (análises: lucratividade, estoque,
  relatórios; 2 conexões) e `fast` (cadastros — lojas, árvore, compradores,
  busca de produto/fornecedor — e simulador; 2 conexões, 60 s). Consulta nova
  de cadastro ou simulador vai com `{ lane: 'fast' }`; nunca pôr consulta de
  minutos na `fast`. No mesmo pool, duas análises seguravam as conexões e a
  tela abria sem lojas/categorias (cancelado aos 30 s, 500 aos 60 s —
  14/12/2026). Fila cheia sai 503 `ACPP_BUSY`, não 500.
- Cadastros em cache por processo numa instância única (`sharedCatalog`):
  pedidos simultâneos viram uma consulta, e vencido o prazo responde com o
  que tem e atualiza por trás. Controller novo do ACPP usa `sharedCatalog()`,
  não `new AcppCatalogUseCases`.
- O `oracleQuery` compartilhado (5 conexões: BPPP, EPP, refeitório, MGPP,
  MIEPP) tem tempo máximo por consulta (`ORACLE_CALL_TIMEOUT_MS`, padrão 45s):
  estourou → conexão descartada e 504 `ORACLE_QUERY_TIMEOUT`; pool sem conexão
  livre → 503 `ORACLE_BUSY`. Sem isso, 5 consultas presas derrubaram todas as
  telas do Consinco em 11/12/2026 (NJS-040). Não tirar o limite.
- Validar contra o Consinco real com `scripts/acpp-smoke.js` (imagem
  descartável, só leitura) antes de deploy que mexa no módulo.
- As análises de Lucratividade e de Estoque (Excel + PDF) são **fila**:
  `POST /acpp/reports` e `POST /acpp/reports/stock` só gravam em `acpp_reports`; quem gera é o worker `acpp-report-worker` (app
  PM2, `instances: 1`). Nunca gerar análise dentro da API (cluster de 2,
  minutos de Oracle + Chromium). Planilha e PDF vão pelo **FileService**
  (`_files`, módulo `ACPP`, restrito na rota `/files/:fileId`); a fila guarda
  só `xlsx_file_id`/`pdf_file_id`. Nunca gravar arquivo da fila direto em
  pasta, e nunca subir um worker de teste contra o banco `global` de produção
  — foi o que deixou a análise #1 sem arquivo em 09/12/2026. Nada é apagado
  automaticamente. DDL: `repositories/mysql/acpp-reports.sql` (+
  `acpp-reports-file-service.sql` e `acpp-reports-stock.sql` em tabela já
  existente).
- Análise de Estoque com duas datas: data passada vem do Consinco **DW**
  (`consincodw.fato_estoque`), só hoje da base produção. Não ler histórico de
  dias passados da produção (`mrl_prodestoquedia`): é o que pesaria nela.

Detalhes, rotas e decisões: [`docs/acpp.md`](docs/acpp.md).

### ⚠️ OCPP (ocorrências e B.O.s) — referência ao Protheus, anexo restrito

Tabelas `ocpp_*` no MySQL `global`; rotas `/ocpp/*` declaradas direto no
`modules/global/routes.js` (sem roteador próprio).

- Filial e representante são **referência** ao Protheus (VARCHAR com zeros à
  esquerda), nunca cópia. A matrícula só identifica o colaborador **com a
  filial** (`representative_branch_code` + `representative_mat`).
- Ocorrências, B.O.s e naturezas têm permissões **independentes**
  (`OCPP_*_OCCURRENCE` / `OCPP_BO_*` / `OCPP_NATURE_*`). Vincular B.O. a
  ocorrência exige também `OCPP_CREATE_OCCURRENCE`.
- Ocorrência finalizada não recebe atualização (409); reabrir exige motivo.
  Situação e "gerou processo" gravam linha no histórico na mesma transação.
  Atualização não tem DELETE.
- `OCPP` está em `RESTRICTED_MODULES` do `files.controller`: o PDF do B.O. só
  sai por `/ocpp/.../file`.

Detalhes: [`docs/ocpp.md`](docs/ocpp.md). Seed:
`src/modules/global/repositories/mysql/ocpp-permissions.sql`.

### ⚠️ Gestão de Acessos (`/access/*`) — registro de alterações com revisão

Desde 28/10/2026 **toda** escrita em `/access/*` vale na hora e grava uma
linha em `_access_requests` com a foto do que havia antes (`previous_state`).
De `ACCESS_MANAGE` a linha nasce `pending` (= aplicada, aguardando revisão);
de `SYSTEM_OWNER`, `approved`. Quem tem `ACCESS_APPROVE` (papel
`ACCESS_APPROVER_TI`) revisa em `/access/requests/:id/approve|reject`:
aprovar só fecha; **recusar desfaz** pela foto e grava em `revert_result` o que
voltou e o que não deu (`skipped`). Ninguém revisa a própria alteração, nem
(fora os donos) uma alteração no próprio cadastro.

Travas (403), antes de qualquer registro:
- `SYSTEM_OWNER` e papel que o tem não aparecem nas listas nem são dados,
  tirados ou editados pela API — **só pelo banco**, até para os donos
  (`ACCESS_OWNER_PROTECTED`).
- Ninguém além dos donos altera o próprio cadastro nem um papel que tem
  (`ACCESS_SELF_EDIT`).
- Só dono dá, tira ou edita `ACCESS_APPROVE` — a permissão ou papel que a
  tem (`ACCESS_REVIEWER_PROTECTED`). Senão um gestor faria um colega revisor
  e os dois aprovariam um ao outro.
- Conta de dono só outro dono altera (`ACCESS_TARGET_IS_OWNER`). No reset de
  senha, que mora no `auth.controller`, as travas e o registro são middlewares
  na rota (`guardOwnerAccount`, `recordPasswordReset`).

- Rota nova de escrita em `/access/*` entra em `AccessRequestUseCases` via
  `_record` (foto + `apply`) e ganha um `case` em `_revert`; não chama o
  `AccessUseCases` direto do controller.
- O registro é gravado ANTES de aplicar; se aplicar falhar, é apagado. Não
  existe alteração sem registro.
- Desfazer não pisa em quem mudou depois: lista (papéis, aplicações,
  permissões) tira só o que a alteração pôs e devolve só o que ela tirou;
  campo só volta se ainda está como a alteração deixou (`listRevert`,
  `fieldRevert`). Reset de senha e senha trocada não voltam.
- O registro guarda o **hash** da senha, nunca o texto; `toPublicRequest` tira
  o campo da resposta.
- Sino de quem revisa = `GET /access/requests/summary` (estado, sem "lido") +
  evento `access:request` no WebSocket. O publisher nunca manda lista vazia:
  sem `toUserIds` o `eventBus` faz broadcast. Prompt do front:
  `docs/access-revisao-frontend-prompt.md`.

DDL: `GIPP-SQL/access-requests-deploy.sql`, depois
`GIPP-SQL/access-revisao-deploy.sql`.

### ⚠️ E-mail (SMTP Locaweb) — só pela fila, desligado por padrão

- `src/infra/mail/mail.service.js` (`nodemailer` fixado em 10.6.1) entrega UMA
  mensagem; não tem fila nem retentativa. **Nunca** chamar `send` dentro de
  requisição HTTP (cluster de 2, SMTP lento): a rota só enfileira, quem envia
  é o worker (Fase 2, `instances: 1`).
- `MAIL_ENABLED` vem desligado (`MAIL_DISABLED`); `MAIL_REDIRECT_TO` manda
  tudo para um endereço só (modo de teste, tira cc/bcc).
- Anexo só como `content` em memória: `path`/`href` são recusados e o
  transporte roda com `disableFileAccess`/`disableUrlAccess`.
- `MailError.retryable` (de `classifyMailError`) decide retentativa: `EAUTH`
  nunca (bloqueia a caixa), desconhecido nunca, timeout sim mas pode duplicar.
- Validar no servidor com `scripts/mail-smoke.sh` (container descartável, só
  leitura, sem build) antes de ligar.
- Fila `mail_queue` (banco global): `POST /global/mail` só grava (202); o
  worker `mail-sender` (PM2, `instances: 1`, `GET_LOCK` por ciclo) envia.
  `sending` órfão vira `interrupted` e **nunca** é reenviado sozinho (pode ter
  saído). Timeout também não repete. Outro módulo que queira mandar e-mail
  chama `MailQueueUseCases.enqueue(..., { source: 'MODULO' })`, nunca o
  `MailService` direto.
- Anexos no `_files` com módulo `MAIL`, restrito em `/files/:fileId`.
- Permissões `MAIL_SEND` (os próprios) e `MAIL_MANAGE` (todos); envio de
  outra pessoa responde 404. Seed: `repositories/mysql/mail-permissions.sql`.
- **Recebidos (Fase 4):** worker `mail-receiver` (PM2, `instances: 1`,
  `GET_LOCK('mail_receiver')`) lê a caixa por IMAP em **somente leitura**
  (`readOnly`/`BODY.PEEK`) — nunca marcar como lido, mover ou apagar. Desligado
  por padrão (`MAIL_IMAP_ENABLED`); essa flag é só da caixa DEDICADA, nunca de caixa
  pessoal. Na primeira vez só anota o ponto (sem histórico). Resposta liga ao
  envio pelo Message-ID (`replied_at`), devolução vira `bounced`. `MAIL_SEND`
  vê só o que responde a envio seu; mensagem solta é de `MAIL_MANAGE`. Anexo
  recebido sai sempre como download. DDL: `repositories/mysql/mail-inbox.sql`
  (rodar ANTES do deploy). Validar com `scripts/mail-smoke.sh --imap`.
- **Caixas por colaborador (Fase 5):** `mail_accounts` (TI cadastra, senha
  **cifrada** AES-256-GCM com `MAIL_ACCOUNTS_KEY`, presa ao endereço) e
  `mail_account_users` (N:N, padrão/cargo/ramal; `_user` não muda). Senha
  nunca sai em resposta nem log; só `SQL_FIND_SECRET` lê `password_enc`.
  `POST /mail` com `account_id` (ausente = padrão). Quem tem caixa ligada
  **não** sai pela do sistema (`0` → 403 `MAIL_ACCOUNT_REQUIRED`; caixa fora do
  ar → 409, nunca cai na do sistema). Remetente e assinatura são fotografados
  na fila. Cargo da assinatura: sugestão da função no Protheus
  (`SRA.RA_CODFUNC` → `SRJ.RJ_DESC`, tabela da empresa por `_user.table_protheus`,
  só da lista `COMPANY_TABLES`), a TI edita. `EAUTH` numa caixa → `invalid_credentials`
  e os e-mails dela **parados sem gastar tentativa** (nunca insistir). Cópia em
  Enviados (`APPEND`) é a única escrita numa caixa e falhar nela não desfaz o
  envio. Gestão só `MAIL_ACCOUNTS_MANAGE`. DDL: `repositories/mysql/mail-accounts.sql`.
- **HTML e resposta:** HTML vindo da API (`source === 'API'`) passa sempre por
  `sanitizeMailHtml` (`infra/mail/mail-html.js`, `sanitize-html` fixado em
  2.17.1 — a 2.18 é ESM e quebra o Jest). Responder = `reply_inbox_id`; só
  recebido que a pessoa vê (senão 404), e a fila fotografa
  `in_reply_to`/`reply_references` (Message-ID validado, máx. 20). Sugestão de
  destinatário só dos envios da própria pessoa. DDL: `mail-reply.sql` (ANTES
  do deploy).
- **Recebidos das caixas de colaborador (Fase 6):** flag própria
  `MAIL_IMAP_ACCOUNTS_ENABLED`; o `mail-receiver` lê as caixas ativas com alguém
  ligado (primeira vez: últimos 30 dias). `mail_inbox.account_id` preenchido =
  **só quem está em `mail_account_users` vê, nem `MAIL_MANAGE` nem dono**. Toda
  consulta nova em `mail_inbox` tem de aplicar essa regra
  (`LINKED_TO_ACCOUNT`/`canSeeInbox`). A caixa do sistema que também está em
  Caixas segue a mesma regra (`systemMailboxConfig`). O corpo do envio também: a
  resposta cita a mensagem recebida, então quem não usa a caixa recebe
  `body_restricted` sem corpo (`isBodyRestricted`). Ligar e desligar pessoas grava
  em `mail_account_events`, só inclusão (DDL ANTES do deploy). Login recusado no IMAP só invalida a caixa
  se o SMTP confirmar. Antes de voltar a versão anterior, apagar as cópias
  (rollback no `mail-accounts-inbox.sql`): ela as mostraria a `MAIL_MANAGE`.

Detalhes e fases: [`docs/mail.md`](docs/mail.md).

## Permissões EPP
| Código | Escopo |
|---|---|
| `EPP_USE` | Leitura geral |
| `EPP_ORDERS` | Ver, criar e atualizar pedidos |
| `EPP_PRODUCTS` | Cadastrar e editar produtos, menus e log_menus |
| `EPP_VIEW_RECIPE` | Acessar receitas Oracle (mobile, oracle_receipe) |
| `MANAGE_EPP` | Administração total |

## Permissões BPPP
| Código | Escopo |
|---|---|
| `BPPP_USE` | `GET /bppp/products` — consulta de preço/estoque/EAN no Consinco |
| `BPPP_MANAGE` | Administração do módulo (hoje equivale a `BPPP_USE`) |

Seed: `src/modules/global/repositories/mysql/bppp-permissions.sql`

## Permissões CPPP
| Código | Escopo |
|---|---|
| `CPPP_USE` | Ver inconsistências, marcações, ajustes e histórico de coleta |
| `CPPP_ADJUST` | Lançar e cancelar ajuste de ponto; abrir o atestado anexado |
| `CPPP_COLLECT` | Cadastrar/editar relógios (IP), disparar coleta e baixar o AFD bruto |

Papéis: `CPPP_RH` (USE + ADJUST) e `CPPP_MANAGER` (os três). Seed em
`GIPP-SQL/cppp-deploy.sql`.

## Permissões ACPP
| Código | Escopo |
|---|---|
| `ACPP_USE` | Todas as rotas `/acpp` (leitura): venda, lucratividade, preço/margem, concorrência, estoque |
| `ACPP_MANAGE` | Administração do módulo (hoje equivale a `ACPP_USE`) |

Não herda de `EPP_USE` (margem é do comercial). Seed:
`src/modules/global/repositories/mysql/acpp-permissions.sql`

## Permissões MAIL
| Código | Escopo |
|---|---|
| `MAIL_SEND` | Enviar e-mail pelo sistema; ver e cancelar os próprios envios (`/mail`) |
| `MAIL_MANAGE` | Ver e cancelar os envios de todos (inclui `MAIL_SEND`) |
| `MAIL_ACCOUNTS_MANAGE` | Cadastrar caixas por colaborador (senha), ligar pessoas, testar conexão (`/mail/accounts`) — TI; não herda de `MAIL_MANAGE` |

Seed: `src/modules/global/repositories/mysql/mail-permissions.sql` e
`mail-accounts.sql` (`MAIL_ACCOUNTS_MANAGE`)

## Permissões OCPP
| Código | Escopo |
|---|---|
| `OCPP_VIEW_OCCURRENCE` | Consultar ocorrências, atualizações e naturezas; B.O.s vinculados |
| `OCPP_CREATE_OCCURRENCE` | Registrar ocorrência e lançar atualização |
| `OCPP_UPDATE_OCCURRENCE` | Editar, finalizar/reabrir, marcar processo, corrigir atualização |
| `OCPP_BO_VIEW` | Consultar B.O.s e abrir os PDFs |
| `OCPP_BO_CREATE` | Lançar B.O. |
| `OCPP_BO_UPDATE` | Editar B.O. e vincular/desvincular de ocorrência |
| `OCPP_NATURE_VIEW` | Consultar naturezas |
| `OCPP_NATURE_CREATE` | Cadastrar natureza |
| `OCPP_NATURE_UPDATE` | Editar e ativar/desativar natureza |

Papéis: `OCPP_VIEWER`, `OCPP_OPERATOR`, `OCPP_MANAGER`, `OCPP_BO_OPERATOR`, `OCPP_NATURE_MANAGER`.
