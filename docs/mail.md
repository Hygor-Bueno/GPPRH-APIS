# E-mail (SMTP da Locaweb)

Envio de e-mail pelo sistema, usando a caixa de e-mail da Locaweb por SMTP
autenticado.

## Situação

| Fase | O quê | Estado |
|---|---|---|
| 1 | `MailService` + configuração + smoke test no servidor | código pronto, aguardando smoke no servidor |
| 2 | Fila `mail_queue`, worker `mail-sender`, rotas `/global/mail`, permissões `MAIL_SEND`/`MAIL_MANAGE` | **código pronto, aguardando deploy** (`scripts/mail-deploy.sh`) |
| 3 | Tela no front (`features/mail`) e envio a partir de outros módulos | tela pronta e validada |
| 4 | Recebidos: worker `mail-receiver` (IMAP, só leitura), `mail_inbox`, respostas/devoluções ligadas ao envio, rotas `/global/mail/inbox` | **código pronto, aguardando `mail-inbox.sql`, smoke `--imap` e deploy** |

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

## Dependência

`nodemailer` **fixado em 10.6.1** (`--save-exact`), versão publicada há mais
de duas semanas na data da escolha (09/12/2026). É JavaScript puro, sem
compilação nativa, então não mexe no `Dockerfile.internal`. Exige Node ≥ 20
(a imagem usa 22).
