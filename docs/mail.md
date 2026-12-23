# E-mail (SMTP da Locaweb)

Envio de e-mail pelo sistema, usando a caixa de e-mail da Locaweb por SMTP
autenticado.

## Situação

| Fase | O quê | Estado |
|---|---|---|
| 1 | `MailService` + configuração + smoke test no servidor | código pronto, aguardando smoke no servidor |
| 2 | Fila `mail_queue`, worker `mail-sender`, rotas `/global/mail`, permissões `MAIL_SEND`/`MAIL_MANAGE` | **código pronto, aguardando deploy** (`scripts/mail-deploy.sh`) |
| 3 | Tela no front (`features/mail`) e envio a partir de outros módulos | tela pronta e validada |
| 4 | Recebidos: worker `mail-receiver` (IMAP, só leitura), `mail_inbox`, respostas/devoluções ligadas ao envio, rotas `/global/mail/inbox` | no ar desde 09/12/2026 16:23, **recebimento desligado** até existir a caixa dedicada |
| 5 | Caixas por colaborador: `mail_accounts` (senha cifrada), "Enviar como", assinatura Peg Pese, cópia em Enviados, rotas `/global/mail/accounts` | **código pronto, aguardando `mail-accounts.sql`, `MAIL_ACCOUNTS_KEY` e deploy** |
| 6 | Recebidos das caixas de colaborador (GIPP-003): o `mail-receiver` lê também as caixas de `mail_accounts`; só quem está ligado à caixa vê | **código pronto, aguardando `mail-account-events.sql`, deploy e `MAIL_IMAP_ACCOUNTS_ENABLED`** |

| 7 | Caixa do sistema escolhida na tela Caixas (`mail_accounts.is_system`), sem usuário e senha no `.env` | **código pronto, aguardando `mail-system-account.sql` e deploy** |

Fases 1–3 no ar desde 09/12/2026 (modo de teste desligado às 14:54).

A Fase 1 não exige rebuild. A Fase 2 exige: o deploy recria **só** o
`api-gipp-enterprises` (alguns segundos fora).

## Regra principal: envio só pela fila

A API roda em cluster de 2 e não pode ficar presa esperando o SMTP (que pode
levar dezenas de segundos ou cair). Por isso:

- **Nunca** chamar `MailService.send` dentro de uma requisição HTTP.
- A rota (Fase 2) só grava na fila; quem envia é o worker `mail-sender`
  (app PM2, `instances: 1`), no mesmo padrão do `repp-reminder` e do
  `acpp-report-worker`.

## Arquivos

| Arquivo | Papel |
|---|---|
| `src/config/mail.js` | Lê `MAIL_*` do ambiente (`loadMailConfig(env)` para teste). `describeMailConfig` = versão sem senha, para log. |
| `src/infra/mail/mail.service.js` | `verify()`, `buildMessage()`, `send()`, `close()`. |
| `src/infra/mail/mail.errors.js` | `MailError` (estende `AppError`) e `classifyMailError`: traduz o erro do nodemailer e diz se é `retryable`. |
| `src/infra/mail/__tests__/mail.service.test.js` | Testes sem rede (transporte falso + `jsonTransport` do nodemailer). |
| `scripts/mail-smoke.js` | Testa rede, login e (opcional) um envio real. |
| `scripts/mail-smoke.sh` | Roda o smoke num container descartável, só leitura, e confere que a produção não mudou. |

## Travas

- **`MAIL_ENABLED`** vem desligado. Sem ele, `send` e `verify` lançam
  `MAIL_DISABLED`. Valor digitado errado também conta como desligado.
- **`MAIL_REDIRECT_TO`** (modo de teste): todo e-mail vai só para esse
  endereço. Cópia e cópia oculta são retiradas. Os destinatários originais vão
  no assunto (`[TESTE para ...]`) e no cabeçalho `X-Original-To`.
- **Anexo só em memória** (`content`). `path`/`href` são recusados e o
  transporte roda com `disableFileAccess`/`disableUrlAccess`. Um dado vindo de
  fora nunca pode fazer o servidor ler um arquivo do disco ou buscar uma URL.
  Na Fase 2, os anexos vêm do FileService (`_files`) e são lidos pelo worker.
- **Assunto com quebra de linha é recusado** (injeção de cabeçalho). O nome do
  remetente tem as quebras de linha removidas.
- **Limites:** `MAIL_MAX_RECIPIENTS` (to + cc + bcc) e `MAIL_MAX_ATTACHMENTS_MB`
  (soma dos anexos).
- **TLS 1.2 ou maior**, com verificação de certificado ligada por padrão.
- **A senha nunca sai:** nem em log, nem na mensagem de erro, nem no smoke
  (que só mostra `passwordSet: true/false`).

## Classificação de falhas (`retryable`)

| Situação | `code` | Repetir? |
|---|---|---|
| Usuário/senha recusados (`EAUTH`) | `MAIL_AUTH_FAILED` | **não**: insistir pode bloquear a caixa |
| TLS (porta × `MAIL_SECURE` errado) | `MAIL_TLS_FAILED` | não |
| Rede: conexão, DNS, socket | `MAIL_CONNECTION_FAILED` | sim |
| Timeout | `MAIL_TIMEOUT` | sim, **com risco de duplicar** (o servidor pode ter aceitado antes de a resposta chegar) |
| Resposta 4xx / 503 do servidor (limite por hora, greylisting) | `MAIL_TEMPORARY_FAILURE` ou `MAIL_RECIPIENT_REJECTED` | sim |
| Resposta 5xx (exceto 503) | `MAIL_REJECTED` ou `MAIL_RECIPIENT_REJECTED` | não |
| Mensagem grande demais | `MAIL_TOO_LARGE` | não |
| Endereço/assunto/corpo inválido | `MAIL_INVALID` (400) | não |
| Desconhecido | `MAIL_SEND_FAILED` | **não**: na dúvida, melhor falhar do que duplicar |

## Configuração no servidor

1. Criar na Locaweb uma caixa **exclusiva do sistema** (ex.: `noreply@` do
   domínio). Não usar a caixa de uma pessoa.
2. Conferir no painel da Locaweb o host SMTP, a porta e os limites de envio
   por hora e por dia.
3. Acrescentar as variáveis `MAIL_*` ao `.env` do servidor (ver
   `.env.example`), com **`MAIL_ENABLED=false`**. Acrescentar variáveis ao
   `.env` não afeta os containers que estão rodando.
4. Pedir a quem administra o DNS do domínio que confira **SPF e DKIM** para a
   Locaweb. Sem eles, os e-mails tendem a cair no spam.

## Smoke test (Fase 1)

No servidor, na pasta do compose:

```bash
cd /home/administrador/Documents/gpprh/api
bash scripts/mail-smoke.sh                    # 1º: rede + login, NÃO envia
bash scripts/mail-smoke.sh voce@empresa.com   # 2º: + 1 e-mail de teste
cat ~/mail-smoke.log
```

- Usa `node:22-bookworm-slim` com `--rm`, sem build. Monta só `.env`, `src`,
  `scripts`, `node_modules` e `package.json`, todos **somente leitura**.
- Antes, aborta se faltar variável, se o código ou o `nodemailer@10.6.1` não
  estiverem na pasta, ou se o destinatário for inválido.
- Registra o `StartedAt` do `api-gipp-enterprises` antes e depois e avisa se
  mudou.
- Etapas do smoke: (1) abre e fecha a conexão TCP nas portas 465 e 587;
  (2) `verify()` (login, sem envio); (3) só com destinatário, **um** e-mail.

**Critério de pronto da Fase 1:** testes passando, login OK no servidor e o
e-mail de teste chegando na **caixa de entrada**, não no spam.

## Fase 2 — fila, worker e rotas

### Fluxo

```
tela / Postman / outro módulo
        │  POST /global/mail  (JSON ou multipart)
        ▼
MailQueueUseCases.enqueue ── valida (mesmo MailService do envio)
        │                 ── anexos → FileService (_files, módulo MAIL)
        ▼
mail_queue (status queued) ──► 202 para quem pediu
        │
        ▼  a cada MAIL_QUEUE_POLL_SECONDS, com GET_LOCK('mail_sender')
worker mail-sender (PM2, instances: 1)
        │  claim atômico → lê anexos → MailService.send
        ▼
sent │ queued de novo (falha temporária) │ failed
```

### Rotas (`/api/v1/global/mail`)

Todas exigem sessão (cookie) e `MAIL_SEND` ou `MAIL_MANAGE`.

| Rota | O quê | Resposta |
|---|---|---|
| `GET /mail/settings` | ligado?, modo de teste?, limites, saldo da hora da pessoa | 200 |
| `POST /mail` | enfileira. JSON: `to`, `cc`, `bcc` (texto "a@x, b@x" ou lista), `reply_to`, `subject`, `html` e/ou `text`. Multipart: os mesmos campos + arquivos em `attachments` | **202** com o e-mail `queued` |
| `GET /mail` | lista (`status`, `mine=1`, `limit`). `MAIL_SEND` vê só os próprios; `MAIL_MANAGE` vê todos | 200 |
| `GET /mail/:id` | detalhe com corpo. De outra pessoa → 404 | 200 |
| `POST /mail/:id/cancel` | só enquanto `queued` (inclusive esperando nova tentativa) | 200 / 409 |

Erros com `code` estável: `MAIL_DISABLED` (503), `MAIL_CONFIG_MISSING` (503),
`MAIL_INVALID` (400), `MAIL_USER_RATE_LIMIT` (429), `MAIL_NOT_FOUND` (404),
`MAIL_NOT_CANCELLABLE` (409).

### Estados

| Estado | Significado |
|---|---|
| `queued` | na fila; com `next_attempt_at` no futuro = esperando nova tentativa |
| `sending` | o worker está entregando |
| `sent` | o SMTP aceitou (`accepted`/`rejected` mostram por destinatário; `redirected_to` se foi em modo de teste) |
| `failed` | erro definitivo ou acabaram as tentativas — `message` diz o porquê |
| `cancelled` | cancelado antes de sair |
| `interrupted` | o worker parou no meio do envio (reinício). **Pode ter saído**: conferir antes de reenviar. Nunca reenviado sozinho |

### Regras da fila

- **Retentativa** (`domain/mail/mail-retry.rules`): só falha temporária
  (`retryable`), até `MAIL_MAX_ATTEMPTS`, com espera de 1, 5, 15 e 30 min.
  **Timeout nunca repete** (pode ter sido aceito) → `failed` com aviso.
- **Teto por hora do servidor** (`MAIL_MAX_PER_HOUR`): atingiu, a fila
  espera — nada é perdido.
- **Teto por pessoa** (`MAIL_USER_MAX_PER_HOUR`): conferido ao enfileirar (429).
- **Modo de teste**: a fila guarda o pedido ORIGINAL; o desvio para
  `MAIL_REDIRECT_TO` é aplicado na hora do envio e fica em `redirected_to`.
- **Trava por ciclo**: `GET_LOCK('mail_sender')`, mesmo modelo do
  `repp-reminder`. Como o envio só acontece com a trava, todo `sending` visto
  no início de um ciclo é órfão → `interrupted`.
- **Desligar**: no SIGTERM o worker termina o e-mail em andamento (até o
  timeout do SMTP; `kill_timeout` 45s) e sai.
- **Anexos**: módulo `MAIL` no `_files`, restrito na rota genérica
  `/files/:fileId`. Só o worker lê.
- **Desligado** (`MAIL_ENABLED=false`): a API recusa com 503 e o worker não
  envia. Nada se acumula.
- Nada é apagado automaticamente (corpo e destinatários ficam na tabela).

### Arquivos da Fase 2

| Arquivo | Papel |
|---|---|
| `repositories/mysql/mail-queue.sql` | DDL da `mail_queue` |
| `repositories/mysql/mail-permissions.sql` | `MAIL_SEND`, `MAIL_MANAGE` |
| `repositories/mysql/mail-queue.queries.js` | SQL |
| `infrastructure/mail/mysql-mail-queue.repository.js` | acesso à fila |
| `infrastructure/mail/mail-attachment.storage.js` | anexos pelo FileService |
| `domain/mail/mail-access.rules.js` | quem vê o quê |
| `domain/mail/mail-retry.rules.js` | quando tentar de novo |
| `application/mail/mail-queue.use-cases.js` | lado da API |
| `application/mail/mail-sender.runner.js` | lado do worker |
| `controllers/mail.controller.js`, `mail.routes.js`, `schemas/mail.schema.js` | HTTP |
| `src/workers/mail-sender.js` + entrada no `ecosystem.docker.config.js` | worker |
| `scripts/mail-deploy.sh` | conferência + deploy com rollback |
| `docs/mail.postman_collection.json` | teste pelo Postman |

(caminhos relativos a `src/modules/global/`, exceto os que começam com `src/`,
`scripts/` ou `docs/`)

### Deploy da Fase 2

1. Rodar no banco `global`: `mail-queue.sql` e `mail-permissions.sql`.
2. `.env` do servidor com as `MAIL_*` (ver `.env.example`). Para o primeiro
   teste: `MAIL_ENABLED=true` **e** `MAIL_REDIRECT_TO=<seu e-mail>`.
3. Conferir (não muda nada):
   ```bash
   cd /home/administrador/Documents/gpprh/api
   bash scripts/mail-deploy.sh
   ```
   Lê o banco pelo container atual, mostra **todos** os commits e alterações
   não commitadas que vão junto no build, e o estado atual das rotas.
4. Aplicar (de preferência em horário de pouco uso):
   ```bash
   bash scripts/mail-deploy.sh --executar
   ```
   Guarda a imagem atual como `api-gipp-enterprises:pre-mail`, faz o build
   com o container antigo no ar, recria **só** o `api-gipp-enterprises` e
   confere: `/global/me` → 401, `/global/mail/settings` → 401 e o worker
   iniciado no log. Qualquer falha → **rollback automático** para a imagem
   anterior.
5. Testar pelo Postman (abaixo). Com o teste OK, tirar o `MAIL_REDIRECT_TO`
   do `.env` e recriar o container (`docker compose up -d --no-deps
   api-gipp-enterprises`; `restart` NÃO relê o `.env`).

### Teste pelo Postman

Importar `docs/mail.postman_collection.json`, ajustar as variáveis
`baseUrl` (URL do backend interno, terminando em `/api/v1`), `username`,
`password` e `to`, e rodar na ordem: Login → Configuração → Enviar → Acompanhar.
O status passa de `queued` para `sent` em até `MAIL_QUEUE_POLL_SECONDS`.

## Fase 4 — e-mails recebidos

### O que faz

O worker `mail-receiver` (PM2, `instances: 1`, `GET_LOCK('mail_receiver')`)
abre a caixa a cada `MAIL_IMAP_POLL_SECONDS` (120s) em **somente leitura**
(`EXAMINE`), copia as mensagens novas para `mail_inbox` e:

| Chegou | `kind` | Efeito no envio (`mail_queue`) |
|---|---|---|
| Resposta de pessoa (In-Reply-To/References = Message-ID de um envio nosso) | `reply` | `replied_at` (primeira resposta) |
| Devolução (DSN `multipart/report` ou MAILER-DAEMON + assunto de falha) | `bounce` | `sent` → `bounced`, `bounced_at`, `message` com o motivo |
| Resposta automática (Auto-Submitted, X-Autoreply, "Ausente"/"Out of office") | `auto_reply` | só fica ligada, não marca respondido |
| Qualquer outra coisa (inclusive "RE:" de conversa que não é nossa) | `message` | — |

Vínculo pelo Message-ID que o SMTP devolveu (`mail_queue.smtp_message_id`,
indexado). Devolução liga pelo `Message-ID:` do original que vem dentro do
relatório.

### Travas

- **Desligado por padrão** (`MAIL_IMAP_ENABLED=false`): o worker sobe, avisa
  uma vez no log e não lê nada. Ligar **só na caixa dedicada** do sistema —
  nunca numa caixa pessoal: tudo o que chega vira registro visível a
  `MAIL_MANAGE`.
- **Só daqui para frente:** na primeira vez o worker só anota o ponto da caixa
  (`mail_inbox_state.last_uid = UIDNEXT-1`), sem importar histórico. Se o
  servidor trocar o `UIDVALIDITY` da pasta, idem (com aviso no log).
- **A caixa nunca é alterada:** `mailboxOpen(..., { readOnly: true })` e
  `fetch` com `BODY.PEEK` — nada é marcado como lido, movido ou apagado.
- **Sem perder, sem duplicar:** o ponto é salvo depois de CADA mensagem; a
  chave única `(mailbox, uid_validity, uid)` ignora repetição. Mensagem
  ilegível é gravada com `parse_error` e não trava as seguintes; erro de banco
  interrompe o ciclo sem avançar o ponto.
- **Tetos:** mensagem acima de `MAIL_IMAP_MAX_MESSAGE_MB` (25) guarda só o
  cabeçalho (`truncated=1`); corpo cortado em 2× `MAIL_MAX_BODY_KB`; até 20
  anexos por mensagem.
- **Anexos** pelo `FileService` (módulo `MAIL`, restrito em `/files/:fileId`),
  com as mesmas validações de tipo/conteúdo/tamanho. Dono no `_files`: quem
  enviou o original; mensagem solta usa `MAIL_IMAP_FILES_USER_ID` (sem ele, o
  anexo fica listado como não guardado). Recusado não derruba a mensagem.
- **Conteúdo de fora:** o HTML é guardado como veio; o front exibe em iframe
  `sandbox` sem script e com CSP que bloqueia imagem remota (rastreio). Anexo
  sai sempre como download (`attachment`, `nosniff`, `CSP sandbox`, HTML/SVG
  viram `application/octet-stream`).
- **Login IMAP** sem `logger` (o padrão do imapflow registraria o comando
  LOGIN) e com TLS verificado (`MAIL_VERIFY_TLS`).

### Quem vê

| Permissão | Recebidos |
|---|---|
| `MAIL_MANAGE` / dono | tudo |
| `MAIL_SEND` | só o que se refere a um envio SEU (resposta, devolução, automática) |

Fora do alcance → 404. Mensagem solta é só de quem administra.

### Rotas (`/api/v1/global/mail`)

| Rota | O quê |
|---|---|
| `GET /inbox?kind=&linked=1&limit=` | lista, sem corpo |
| `GET /inbox/:id` | com corpo (`text`, `html`) e anexos (`index`, `available`, `skipped`) |
| `GET /inbox/:id/attachments/:index` | download do anexo (409 se não foi guardado) |
| `GET /:id` | ganhou `replies` (o que chegou ligado ao envio) |
| `GET /settings` | ganhou `inbox_enabled` |

Status novo `bounced` em `GET /?status=`; envios têm `replied_at`/`bounced_at`.

### Arquivos da Fase 4

| Arquivo | Papel |
|---|---|
| `src/modules/global/repositories/mysql/mail-inbox.sql` | DDL (`mail_inbox`, `mail_inbox_state`, ALTER da `mail_queue`) + conferência e rollback |
| `src/config/mail.js` (`imap`) | `MAIL_IMAP_*`, com padrão nas variáveis do envio |
| `src/infra/mail/mail-imap.client.js` | `imapflow` 2.12.2: conectar, abrir só leitura, UIDs novos, baixar |
| `src/infra/mail/mail-inbox.parser.js` | `mailparser` 3.15.2: MIME → campos, anexos, relatório de devolução |
| `src/modules/global/domain/mail/mail-inbox.rules.js` | regras puras: Message-ID, classificação, leitura do DSN |
| `src/modules/global/application/mail/mail-receiver.runner.js` | um ciclo (ponto de partida, vínculo, anexos, marcar envio) |
| `src/modules/global/application/mail/mail-inbox.use-cases.js` | lista/detalhe/anexo com a regra de quem vê |
| `src/modules/global/infrastructure/mail/mysql-mail-inbox.repository.js` | SQL (`mail-inbox.queries.js`) |
| `src/workers/mail-receiver.js` | processo PM2 |

### Ligar (ordem)

1. Rodar `mail-inbox.sql` no banco global (**antes** do deploy: a lista de
   envios já lê `replied_at`/`bounced_at`).
2. `bash scripts/mail-smoke.sh --imap` — login IMAP e a pasta aberta só para
   leitura (mostra quantas mensagens há; não mexe em nada).
3. `bash scripts/mail-deploy.sh` (confere) e `--executar`. O receptor sobe
   desligado.
4. Com a caixa **dedicada** no `.env` (`MAIL_USER`/`MAIL_PASSWORD`, ou
   `MAIL_IMAP_USER`/`MAIL_IMAP_PASSWORD`), `MAIL_IMAP_ENABLED=true` e
   `docker compose up -d --no-deps --force-recreate api-gipp-enterprises`
   (`restart` não relê o `.env`). No log `logs/mail-receiver-out.log`:
   "ponto de partida anotado".

Desligar: `MAIL_IMAP_ENABLED=false` + o mesmo `up -d --force-recreate`. O que
já foi copiado continua no banco.

## Fase 5 — caixas por colaborador

### O que faz

Cada pessoa (ou departamento) envia pela **própria caixa da Locaweb**: o
"De:" é a caixa dela, as respostas voltam para ela, e uma cópia fica na pasta
**Enviados** dessa caixa (aparece no webmail como se tivesse sido enviada de
lá). Quem não tem caixa ligada **não envia pela tela** (ver Fase 7).

- **TI cadastra** a caixa (`mail_accounts`): endereço, nome do "De:",
  compartilhada ou não, telefone do setor e a senha. Liga as pessoas
  (`mail_account_users`, N:N) com cargo, ramal e qual é a caixa padrão dela.
  `_user` não muda.
- **Caixa compartilhada** (departamento: `bi@`, `suporte.ti@`): o "De:" sai
  como `Pessoa · Caixa` e a assinatura mostra o departamento.
- **Assinatura Peg Pese** (modelo do Hygor, 23/12/2026; tabelas e estilos inline,
  imagens embutidas por `cid:`, 13 KB) com faixa, logo, nome, cargo, departamento,
  WhatsApp, telefone, e-mail, site e o rodapé fixo da empresa (redes, LinkedIn e
  endereço, em `COMPANY`). O número da pessoa vence o da caixa; **celular** (DDD + 9
  dígitos) sai com o ícone do WhatsApp, junto com o telefone da caixa. Fonte: Century
  Gothic (a Montserrat do modelo não existe nos programas de e-mail). Só nos envios
  por caixa de colaborador.
- **Escolha no envio:** `GET /mail/settings` devolve `senders` (as caixas da
  pessoa, a padrão primeiro). `POST /mail` aceita `account_id`: ausente = a
  padrão (se fora do ar, outra dela que esteja no ar); caixa que não é dela =
  403; caixa fora do ar = 409 com o motivo. **Quem tem caixa ligada não sai
  pela do sistema** (decisão de 09/12/2026): `0` → 403 `MAIL_ACCOUNT_REQUIRED`,
  e a tela não oferece a opção (uma caixa só aparece fixa, com cadeado). Sem
  caixa ligada, sai pela do sistema. Só a tela (`source = API`) escolhe
  caixa — outros módulos saem pela do sistema.
- **Cargo sugerido:** `GET /mail/accounts/users/:userId/job-title` lê a função
  no Protheus (`SRA.RA_CODFUNC` → `SRJ.RJ_DESC`, na tabela da empresa de
  `_user.table_protheus`, aceita só se estiver em `COMPANY_TABLES`; matrícula e
  filial como texto) e devolve em caixa normal (`AUX ADMINISTRATIVO II` →
  `Aux Administrativo II`). Ao ligar uma pessoa a tela já preenche; a TI edita.
  Protheus fora do ar não é erro: volta `job_title: null` com o motivo.
- Remetente, nome e dados da assinatura são **fotografados no pedido**
  (`mail_queue.account_id/from_address/from_name/signature`): mudar cargo
  depois não altera o que já está na fila.

### Travas

- **Senha cifrada** com AES-256-GCM (`infra/mail/mail-credentials.cipher.js`),
  chave `MAIL_ACCOUNTS_KEY` só no `.env`. A cifra é presa ao endereço (AAD):
  copiada para outra linha, não abre. Nenhuma resposta da API tem senha ou
  cifra — só `has_password` e a data. O endereço não muda depois de
  cadastrado (para outro endereço, cadastre outra caixa).
- **Gestão é só `MAIL_ACCOUNTS_MANAGE`** — não herda de `MAIL_MANAGE`.
- **Senha recusada (`EAUTH`) nunca é repetida:** a caixa vira
  `invalid_credentials`, o e-mail volta para a fila **sem gastar tentativa** e
  todos os da caixa ficam parados (`SQL_NEXT_DUE` pula caixa que não está
  `active`). A TI troca a senha (ou "Testar conexão" com sucesso) e eles
  saem sozinhos. Os das outras caixas e do sistema seguem normalmente.
- **Chave ausente/trocada** (senha ilegível): o e-mail é segurado por 30 min
  e a caixa **não** é marcada inválida — o problema é do servidor.
- **Cópia em Enviados** é a única escrita que o sistema faz numa caixa
  (`APPEND` com `\Seen`, só na pasta `\Sent` ou "Enviados/Sent"; nunca
  cria pasta). Falha na cópia **não** desfaz o envio: vira `sent_copy =
  'failed'` e o aviso na mensagem do e-mail.
- Conexões SMTP/IMAP da caixa abrem para UM envio e fecham; a senha decifrada
  não fica em memória entre envios.
- "Testar conexão" é a única chamada à Locaweb dentro de requisição (login
  SMTP + IMAP, 15 s cada, sem enviar nada) — como no CPPP.

### Rotas (`/api/v1/global/mail/accounts`, só `MAIL_ACCOUNTS_MANAGE`)

| Rota | O quê |
|---|---|
| `GET /accounts` | lista (sem senha) |
| `POST /accounts` | cadastra: `address`, `display_name`, `password`, `shared`, `phone`, `save_to_sent` |
| `GET /accounts/users?q=` | busca pessoas ativas (nome/login) para ligar |
| `GET /accounts/:id` | caixa + pessoas ligadas |
| `PATCH /accounts/:id` | edita; `password` preenchido troca a senha |
| `POST /accounts/:id/test` | login SMTP + IMAP, acha a pasta Enviados |
| `POST /accounts/:id/system` | passa a ser a caixa do sistema (testa o login antes; Fase 7) |
| `POST /accounts/:id/activate` / `deactivate` | liga/desliga (desligada segura os e-mails dela) |
| `PUT /accounts/:id/users/:userId` | liga pessoa: `is_default`, `job_title`, `phone` |
| `DELETE /accounts/:id/users/:userId` | desliga pessoa |
| `GET /accounts/:id/users/:userId/signature` | prévia do "De:" e da assinatura (logo em `data:`) |

### Arquivos da Fase 5

| Arquivo | Papel |
|---|---|
| `repositories/mysql/mail-accounts.sql` | DDL: `mail_accounts`, `mail_account_users`, ALTER da `mail_queue`, permissão |
| `repositories/mysql/mail-accounts.queries.js` | SQL (só `SQL_FIND_SECRET` lê `password_enc`) |
| `infrastructure/mail/mysql-mail-account.repository.js` | adapter MySQL |
| `application/mail/mail-account.use-cases.js` | gestão (TI), teste de conexão, escolha do remetente |
| `infra/mail/mail-credentials.cipher.js` | AES-256-GCM da senha |
| `infra/mail/mail-signature.js` + `assets/*.png` | assinatura HTML/texto |
| `infra/mail/mail.service.js` | `send(msg, {account, keepCopy})`, `verifyAccount` |
| `infra/mail/mail-imap.client.js` | `findSentFolder`, `appendSent` |
| `docs/mail-assinatura/` | prévia e logo originais da assinatura |

### Ligar (ordem)

1. Gerar a chave e pôr no `.env` (guardar uma cópia fora do servidor —
   perder a chave = recadastrar todas as senhas):
   `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`
   → `MAIL_ACCOUNTS_KEY=...`. Opcional: `MAIL_SIGNATURE_SITE`,
   `MAIL_SIGNATURE_NOTICE`.
2. Rodar `mail-accounts.sql` no banco global (**antes** do deploy: a fila já
   grava as colunas novas) e dar `MAIL_ACCOUNTS_MANAGE` ao papel da TI.
3. `bash scripts/mail-deploy.sh` (confere) e `--executar`. No log do
   `mail-sender`: "caixas de colaborador: chave OK".
4. Na tela "Caixas de e-mail": cadastrar, **Testar conexão**, ligar as pessoas.

## Escrever com formatação, sugestões e responder (09/12/2026)

### O que faz

- **Texto formatado:** a tela manda `html` (negrito, itálico, sublinhado,
  riscado, listas, citação, link) junto com `text`. O backend **sanitiza** o
  HTML de quem vem pela API (`source === 'API'`) com `sanitize-html` em
  `src/infra/mail/mail-html.js`: só p/div/br/b/strong/i/em/u/s/strike/ul/ol/
  li/a/blockquote/hr; link só http/https/mailto e sempre
  `target=_blank rel="noopener noreferrer"`; conteúdo de script/style some.
  Outro módulo que enfileira (`source: 'MODULO'`) não passa pelo sanitizador —
  o HTML dele é do próprio código.
- **Sugestão de destinatário:** `GET /mail/recipients?q=` devolve até 8
  endereços dos últimos 300 envios **da própria pessoa** (não cancelados),
  ordenados por "começa com", frequência e data. Nunca lista endereços de
  outros usuários.
- **Assinatura na tela:** `GET /mail/senders/:id/signature` mostra a
  assinatura como vai sair — só de caixa ligada à pessoa (senão 404).
- **Responder:** `POST /mail` com `reply_inbox_id` (id de `mail_inbox`). O
  backend confere que a pessoa **vê** aquele recebido (mesma regra da tela de
  Recebidos; senão 404 `MAIL_REPLY_NOT_FOUND`), e a fila fotografa
  `in_reply_to` (Message-ID do recebido) e `reply_references` (a cadeia,
  máximo 20). O worker manda `In-Reply-To`/`References`, então o cliente de
  quem recebe agrupa na mesma conversa. Message-ID fora do formato `<a@b>` é
  descartado, nunca repassado.
- A tela: rascunho no navegador (`gipp.mail.draft.v1.<userId>`, sem anexo),
  Ctrl+Enter envia, arrastar arquivo na folha anexa, "Responder" e "Responder
  a todos" no recebido (`?tab=compose&reply=<id>&all=1`).

⚠️ A resposta a um e-mail enviado pela caixa de um colaborador chega **na
caixa dele**, não na do sistema. Ela só aparece em Recebidos com a leitura das
caixas de colaborador ligada (Fase 6).

### Ligar (ordem)

1. Rodar `repositories/mysql/mail-reply.sql` no banco global (**antes** do
   deploy: a fila passa a gravar `reply_inbox_id`, `in_reply_to`,
   `reply_references`).
2. `bash scripts/mail-deploy.sh` (confere as 3 colunas) e `--executar`.

## Fase 6 — recebidos das caixas de colaborador (GIPP-003, 23/12/2026)

### O que faz

Depois da caixa do sistema, o mesmo worker `mail-receiver` passa por cada caixa
de `mail_accounts` **ativa, com senha e com alguém ligado**, e copia o que chegou
para `mail_inbox` com `account_id` preenchido. Vale para mensagem nova, resposta
e devolução; resposta e devolução continuam marcando o envio original.

- **Independe de a pessoa estar com o GIPP aberto:** quem lê é o servidor, a cada
  `MAIL_IMAP_POLL_SECONDS`.
- **Primeira leitura:** importa os últimos `MAIL_IMAP_ACCOUNTS_DAYS` dias (30), em
  lotes de `MAIL_IMAP_BATCH` por ciclo. Troca de `UIDVALIDITY` não reimporta.
- **Só a `INBOX`:** mensagem que um filtro move para outra pasta não entra.
- **Continua somente leitura:** nada é marcado como lido, movido ou apagado.
- **Caixa do sistema cadastrada também em Caixas** (mesmo sem ninguém ligado): é lida uma
  vez só, com as regras de caixa de colaborador. As mensagens já copiadas passam a
  ter `account_id`, entram os últimos `MAIL_IMAP_ACCOUNTS_DAYS` dias (as repetidas
  são ignoradas) e **`MAIL_MANAGE` deixa de ver a caixa**. Quem enviou pelo sistema
  continua vendo a resposta ao próprio envio. Log: "a caixa do sistema é também a
  caixa #N". Se não quiser isso, não cadastre o endereço do sistema em Caixas.
  A regra segue só a flag: uma `MAIL_ACCOUNTS_KEY` inválida não a desliga.
  **Desligar a flag** volta à regra antiga para as mensagens **novas** dessa caixa
  (`MAIL_MANAGE` as vê até a flag ser religada). `MAIL_IMAP_USER` tem de ser igual ao
  endereço cadastrado: com um apelido, a caixa seria lida duas vezes.

### Quem vê (decisão do Hygor, 23/12/2026)

| Mensagem | Quem vê |
|---|---|
| Caixa do sistema também cadastrada em Caixas | quem está ligado a ela; e quem enviou pelo sistema vê a resposta ao próprio envio |
| Caixa do sistema (`account_id` NULL) | como antes: `MAIL_MANAGE`/dono tudo; `MAIL_SEND` o que responde a envio seu |
| Caixa de colaborador | **só quem está em `mail_account_users`** — `MAIL_MANAGE` e dono **não** veem |

A regra vale na lista, no detalhe, no anexo, em "Responder" e em "Chegou de
volta" no detalhe do envio. Ligar alguém a uma caixa dá acesso a **tudo** o que
já foi copiado dela; desligar tira na hora.

**O corpo do envio segue a caixa:** a resposta cita a mensagem que chegou. Em
"Envios", `MAIL_MANAGE` e dono continuam vendo assunto, destinatários e situação de
todos, mas `GET /mail/:id` volta sem `html` e `text` (`body_restricted: true`) quando o
envio saiu de uma caixa que a pessoa não usa, ou responde a mensagem que ela não vê.

**Histórico:** ligar, desligar, cadastrar caixa e trocar senha gravam em
`mail_account_events` (quem, para quem, quando), na mesma transação. O código só
inclui; a consulta pronta está em `mail-account-events.sql`.

### Falhas

- Erro numa caixa vai para `mail_inbox_state.last_error` (chave
  `conta:<id>:INBOX`) e para o log; as outras seguem.
- **Login recusado no IMAP** é confirmado uma vez no SMTP. Os dois recusam →
  `invalid_credentials`, como no envio. Só o IMAP recusa → a leitura daquela
  caixa espera 1 h e o envio não é afetado (instabilidade não pode parar envio).

### Ligar (ordem)

1. Rodar `repositories/mysql/mail-accounts-inbox.sql` no banco global (**antes** do
   deploy: a lista lê `mail_inbox.account_id`) e `mail-account-events.sql` (ligar e
   desligar pessoas grava nela).
2. `bash scripts/mail-deploy.sh` (confere) e `--executar`, com
   `MAIL_IMAP_ACCOUNTS_ENABLED` ainda desligada. Assim um rollback automático não
   encontra mensagem pessoal no banco.
3. Publicar o frontend.
4. `MAIL_IMAP_ACCOUNTS_ENABLED=true` no `.env` e
   `docker compose up -d --no-deps --force-recreate api-gipp-enterprises`.
5. Conferir em `logs/mail-receiver-out.log`: "caixas de colaborador: LIGADO", depois
   "caixa #N: ponto de partida anotado" e, 2 minutos depois, "N nova(s)".

⚠️ **Voltar para uma versão anterior:** ela não conhece `account_id` e mostraria as
mensagens pessoais a quem tem `MAIL_MANAGE`. Antes, siga o rollback no fim do
`mail-accounts-inbox.sql` (desligar, apagar as cópias, só então trocar a imagem).

### Lista

`GET /mail/inbox?limit=` aceita até 500 (padrão `MAIL_LIST_LIMIT`); a tela pede de
100 em 100. Cada item traz `account` (`{id, address, display_name}` ou `null`), e
`GET /mail/settings` traz `inbox_accounts_enabled`.

## Fase 7 — caixa do sistema no banco (GIPP-003, 23/12/2026)

### O que faz

A **caixa do sistema** (por onde saem os e-mails automáticos do GIPP) passa a
ser uma das caixas de `mail_accounts`, marcada com `is_system = 1`. Trocar a senha
ou a caixa é na tela Caixas e vale no e-mail seguinte (envio) e no ciclo seguinte
(leitura), sem `.env` nem reinício.

- **Pessoa não usa a caixa do sistema.** Da tela, sem caixa ligada em Caixas >
  Pessoas, o envio é recusado: 403 `MAIL_ACCOUNT_NOT_LINKED`, e `GET /settings` traz
  `account_required: true` (a tela avisa no lugar da folha). Vale também para gestor e
  dono do sistema. Só outro módulo (`source` ≠ `API`) sai por ela; hoje nenhum manda.
  Apagar o login do `.env` **não** bloqueia nada: com uma marcada, ele já é ignorado.
- **Uma por vez**, garantido pelo índice único: `1` = a do sistema, `NULL` = as
  outras (nunca `0`).
- **Sem nenhuma marcada, vale o `.env`** (`MAIL_USER`/`MAIL_PASSWORD`): o deploy
  sozinho não muda nada.
- **Com uma marcada, o `.env` é ignorado**, mesmo com a senha dela recusada: voltar
  sozinho para o login antigo esconderia o problema e insistiria numa senha velha.
- **Marcar testa o login antes** (`POST /accounts/:id/system`). Recusado → 409, nada muda.
- **Não dá para desativar** a caixa do sistema: escolha outra antes.
- **Senha recusada:** os e-mails sem caixa ficam na fila, sem gastar tentativa, e
  saem quando a senha for trocada ou outra caixa for escolhida.
- **Sem assinatura e sem cópia em Enviados** nos envios do sistema, como antes (o
  envio de uma pessoa não aparece na pasta Enviados de quem usa a caixa).
- A troca grava `system_set` em `mail_account_events` (quem e quando).

### Leitura

Lida mesmo sem ninguém ligado e mesmo com `MAIL_IMAP_ACCOUNTS_ENABLED` desligada
(depende só de `MAIL_IMAP_ENABLED`). As mensagens têm `account_id`: só os ligados à
caixa veem, e quem enviou pelo sistema vê a resposta ao próprio envio. São gravadas
como `sistema:<id>:INBOX`; o ponto de leitura é o da caixa (`conta:<id>:INBOX`),
então marcar e desmarcar não importa de novo.

Ao trocar para **outra** caixa, a resposta que ainda chegar na antiga é vista só por
quem está ligado à antiga.

### Ligar (ordem)

1. Rodar `repositories/mysql/mail-system-account.sql` no banco global (**antes** do deploy).
2. `bash scripts/mail-deploy.sh` (confere) e `--executar`. Publicar o frontend.
3. Em Caixas, "Usar no sistema" na caixa escolhida.
4. Conferir em `logs/mail-sender-out.log` e `logs/mail-receiver-out.log`:
   "caixa do sistema: #N, com a senha do banco".
5. Depois de alguns dias, apagar os valores de `MAIL_USER`, `MAIL_PASSWORD`,
   `MAIL_IMAP_USER` e `MAIL_IMAP_PASSWORD` do `.env` e recriar o container.
   `MAIL_HOST` e `MAIL_ACCOUNTS_KEY` ficam.

⚠️ **Voltar para uma versão anterior** exige `MAIL_USER`/`MAIL_PASSWORD` no `.env`:
ela não conhece `is_system`. O `mail-smoke.sh` também testa só o login do `.env`; para
a caixa do banco, use "Testar" na tela.

## Dependência

`nodemailer` **fixado em 10.6.1** (`--save-exact`), versão publicada há mais
de duas semanas na data da escolha (09/12/2026). É JavaScript puro, sem
compilação nativa, então não mexe no `Dockerfile.internal`. Exige Node ≥ 20
(a imagem usa 22).

`sanitize-html` **fixado em 2.17.1**: a 2.18 puxa o `htmlparser2` 12, que é só
ESM e quebra o Jest (CommonJS). Não atualizar sem rodar os testes de e-mail.
