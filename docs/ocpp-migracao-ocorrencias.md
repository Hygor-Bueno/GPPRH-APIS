# OCPP — Migrações temporárias: planilhas de ocorrências e B.O.s do legado

Módulo **temporário** para trazer as ocorrências das planilhas (.xlsx) para o
OCPP. Acesso: só `SYSTEM_OWNER`. Tela: **Ocorrências › Migração de planilhas**.

## O que acontece com as planilhas

Nada fica guardado: o .xlsx é lido **em memória** no upload. Só as linhas vão
para `ocpp_occurrence_migration` (texto original + o que foi resolvido),
junto com o SHA-256 do arquivo. Reimportar o mesmo arquivo não duplica
(chave `file_hash + aba + linha`).

## Planilha

Cabeçalho `Data | Loja | Natureza | Título | Descrição | Ações`, achado pelo
**nome** (sem acento/caixa) nas 10 primeiras linhas da aba; ordem e
colunas extras não importam. Linha totalmente vazia é pulada.

Planilhas antigas variam, e os nomes aceitos estão em `HEADER_FIELDS`
(`occurrence-migration.rules.js`):

| Campo | Nomes aceitos |
|---|---|
| Data | Data, Data da ocorrência, Data do fato, Dia |
| Loja | Loja, Filial, Unidade |
| Natureza (opcional) | Natureza, Natureza da ocorrência, Tipo, Tipo de ocorrência, Categoria |
| Título | Título, **Caso**, Assunto, Ocorrência |
| Descrição | Descrição, Descrição do caso, Detalhes, Relato, Histórico |
| Ações | Ações, Ação, Ações tomadas, Providências, Providências tomadas |

Obrigatórios: Data, Loja e Título. Ex.: `Loja | Caso | Data | Descrição | Ações`.

**Validação em sequência** (tela, como a dos B.O.s): coluna "Validar" e botão
"Validar em sequência". À esquerda a linha da planilha com as palavras-chave
de natureza destacadas onde a busca olha; à direita pendências (com o porquê),
sugestões (`branch_candidates` — filiais com o mesmo nome; `nature_candidates`
— naturezas que as palavras-chave acharam) e a correção; "Confirmar e próximo"
grava e avança. O "Testar" das palavras-chave na tela das ocorrências usa
`GET /occurrences/keyword-preview` (mesmos textos da validação: natureza e
título; sem natureza, título/caso e descrição) e mostra os conflitos. Quem já
tinha o deploy roda `ocpp-occurrence-migration-candidates.sql`.

**Só a primeira aba visível** de cada arquivo é lida (as outras costumam ser
relatório mensal ou análise); o resultado da importação lista as abas não
lidas. Marcar "Ler todas as abas" no envio (`all_sheets=true`) lê todas as
visíveis — aba sem o cabeçalho volta com erro e não grava nada.

## Como cada coluna vira ocorrência

| Planilha | Destino | Regra |
|---|---|---|
| Data | `occurred_at` (00:00) | Data do Excel, serial ou `DD/MM/AAAA`. Vazia, inválida ou futura → `DATE_INVALID` |
| Loja | `branch_code` | Chave = só o nome (sem "peg pese", número, endereço). Equivalência manual → senão nome de UMA filial do Protheus. Nenhuma → `BRANCH_UNMAPPED`; várias → `BRANCH_AMBIGUOUS` |
| Natureza | `nature_id_fk` | Correção da linha → equivalência manual → título igual (normalizado) → **palavras-chave de natureza** (as mesmas dos B.O.s, cadastradas em qualquer das duas telas). Com natureza preenchida, as palavras-chave olham a natureza e depois o título; **sem natureza** (coluna ausente ou vazia), o título e depois a descrição. Sem achar: `NATURE_UNMAPPED` (texto sem equivalência) ou `NATURE_MISSING` (planilha sem natureza); naturezas diferentes → `NATURE_AMBIGUOUS`. Natureza inativa vale (é histórico) |
| Título | `title` | Até 250 caracteres (curto vale), senão `TITLE_INVALID`. **Vazio** → nome da natureza resolvida |
| Descrição | `description` | Como veio |
| Ações | histórico | Um registro **tipo ação** com a data da ocorrência |

Toda ocorrência nasce **em andamento** e com um registro **tipo atualização**
"Migrado da planilha X, aba Y, linha N". Autor: quem rodou a migração.

`DUPLICATE_SUSPECT`: mesma data + loja + título numa linha anterior ou numa
ocorrência que não veio da migração. "Não é duplicada" libera a linha.

## Status

`pending` → `validated` | `review` → `processing` → `migrated` | `error`; `ignored` à parte.
Toda troca é `UPDATE ... WHERE status IN (...)` (2 instâncias). Cada linha
migra numa transação (ocorrência + histórico + baixa da linha). `processing`
parado há mais de 15 min volta no "Reprocessar".

## Rotas (`/api/v1/global/ocpp/migration/occurrences`)

`GET /summary` · `GET /` (status, issue_code, file_name, search, page, limit) · `GET /:id` ·
`POST /import` (multipart `files`, até 20 × 10 MB) · `POST /validate {ids?}` ·
`POST /migrate {ids?, limit?}` (padrão 5, teto 100) · `POST /retry` ·
`PATCH /:id {date?, title?, branch_code?, nature_id?, allow_duplicate?}` ·
`PATCH /:id/ignore` · `PATCH /:id/restore` · `GET /unmapped/:kind` (branch|nature) ·
`GET /maps` · `PUT /maps {kind, source_key, target}` · `DELETE /maps?kind&source_key`.
Mudar equivalência revalida tudo que não migrou.

## Implantação

1. Rodar `src/modules/global/repositories/mysql/ocpp-migration/ocpp-occurrence-migration-deploy.sql`.
2. `docker compose build && docker compose up -d`.

## Roteiro

Importar planilhas → mapear lojas e naturezas pendentes → conferir revisão
(datas, títulos, duplicadas) → **migrar lote de teste (5)** → abrir 2 ou 3 em
Ocorrências → migrar o restante → Reprocessar erros → ignorar o que não entra.

## B.O.s do legado (`GIPP.gbo`)

Tela: **Ocorrências › Migração de B.O.s**. Rotas em `/api/v1/global/ocpp/migration/police-reports`
(mesmas do bloco acima, mais `POST /load`, `POST /files`, `PUT /:id/representative`,
`POST /:id/file` — PDF de UMA linha, campo `file`, qualquer nome — e `GET /:id/file`, que
abre o PDF anexado para conferir) e a lista de gestores: `GET /managers`, `POST /managers`
(`{ entries: [{ name, branch_code?, registration? }] }`, até 500 — só o nome vale se houver UM
colaborador com o nome completo; homônimo volta `AMBIGUOUS` com candidatos) e `DELETE /managers?name=`
(desfaz o representante que aquele nome achou nas linhas não migradas e revalida).
Quem já tinha rodado o deploy antes da lista roda `ocpp-police-report-migration-managers.sql`.

1. **Carregar do legado** — `INSERT ... SELECT` de `GIPP.gbo` com os textos
   **inteiros** (precisa de `SELECT` em `GIPP.gbo` para o usuário do `poolGlobal`).
   Rodar de novo traz códigos novos e atualiza só os textos brutos dos já
   carregados (correções, representante e PDF ficam).
2. **Enviar PDFs** (até 20 por requisição; a tela manda em lotes) — dígitos antes do primeiro hífen do nome =
   `codigo` (`1-boletim de ocorrência`, `12 - Boletim de Ocorrencia`). Gravados pelo
   armazenamento do OCPP (`_files`, módulo OCPP), como no cadastro. Reenviar troca o PDF.
3. **Validar** — por linha:

| Legado | Destino | Regra |
|---|---|---|
| `n_boletim` | `report_number` | Texto sem letra/dígito ("." "-") = vazio → `NUMBER_EMPTY` |
| `iniciado_em` | `report_date` | Inválida/futura → `DATE_INVALID` |
| `vitima`, depois `local` | `branch_code` | Equivalência da vítima (texto inteiro) → na vítima: CNPJ de UMA filial (`M0_CGC`), nome de UMA filial contido no texto, **palavra-chave de loja** (ex.: "av interlagos" → 0101). Se a vítima não der UMA loja, o mesmo no `local` (endereço). Senão `BRANCH_UNMAPPED`/`_AMBIGUOUS` |
| `natureza` | `nature_id_fk` | Equivalência → título igual → **palavras-chave** (cadastradas na tela). Uma palavra-chave pode juntar termos com `+` e só vale se TODOS aparecem (`furto + tenta + estabelecimento`); termo casa no começo de palavra (`tenta` pega "tentado" e "tentativa"). A mais específica tira a que ela cobre (`furto` sai quando `furto + tenta` também bateu). Sobrando naturezas diferentes (B.O. com vários crimes) → `NATURE_AMBIGUOUS`, com as naturezas achadas em `nature_candidates` — a tela só oferece essas. O cabeçalho de categoria ("Espécie: Título II - Patrimônio (arts. 155 a 183)") e faixas de artigos são ignorados na busca — senão `155` casaria em todo roubo. O "Testar" com a natureza escolhida mostra quantas linhas ficariam com mais de uma natureza |
| `representante` | filial + matrícula (ou GIPP antigo) | CPF válido no texto → Protheus (um só); senão **lista de gestores** (nome da lista no texto do representante, depois no da vítima; dois nomes no mesmo texto não valem); senão nome completo igual a UM colaborador (o nome sai de "Nome:" quando o texto tem o rótulo); senão o mesmo — CPF, depois nome único — no **cadastro do GIPP antigo** (`GIPP.rh_dados` + `rh_documentos`). Senão `REPRESENTATIVE_UNRESOLVED` (escolher no Protheus, no GIPP antigo ou marcar "não encontrado") |
| PDF | `file_id_fk` | Sem PDF → `PDF_MISSING`. Registro que não tem o B.O. em arquivo: marcar **"Sem PDF"** na revisão (`PATCH /:id { without_file: true }`) — migra sem arquivo, anexa-se depois na edição do B.O. |

Decisões: sem representante, loja ou PDF a linha **fica em revisão** (nada
migra incompleto). O B.O. migrado é **avulso** (sem ocorrência).

DDL: `repositories/mysql/ocpp-migration/ocpp-police-report-migration-deploy.sql`
(depois do das ocorrências — amplia o `kind` de `ocpp_migration_map`). Quem já
tinha rodado o deploy antes do `local` roda `ocpp-police-report-migration-local.sql`
e clica em "Carregar do legado" de novo (só preenche o local das linhas já carregadas).
Quem já tinha rodado antes dos textos inteiros roda
`ocpp-police-report-migration-full-text.sql` (colunas `TEXT` + `nature_candidates`),
depois "Carregar do legado" e "Validar".

**Validação em sequência** (tela): coluna "Validar" em cada linha e botão
"Validar em sequência". O modal segue as linhas da página da tabela: à esquerda
o texto do legado com destaque (palavras-chave de loja e natureza, gestores,
CNPJ/CPF) e o PDF embutido; à direita pendências, **sugestões** (lojas de
`branch_candidates` e naturezas de `nature_candidates` — um clique preenche) e a
correção; "Confirmar e próximo" grava (`PATCH /:id`, revalida) e avança.
Quem já tinha o deploy roda `ocpp-police-report-migration-candidates.sql`.

**Representante — ativos e demitidos.** A busca automática (CPF, lista de
gestores, nome) já usa `view_employee_with_company_info`, que traz demitidos.
Para escolher à mão, a validação usa `MigrationEmployees` (não o `Employees`
de `@/entities/employee`, que chama `pcr_get_employees_paginated` e só lista
ativos), pela rota `GET /police-reports/employees?search=&branch_code=&situation=all|active|dismissed&page=&limit=`
(até 50 por página). Já abre buscando o nome lido de "Nome:" no texto do representante.

**Representante do GIPP antigo e "não encontrado" (só na migração).**

| Situação | Origem (`representative_source`) | O que o B.O. migrado grava |
|---|---|---|
| Achado no GIPP antigo e a mesma pessoa está no Protheus (CPF do cadastro antigo, depois nome completo único) | `legacy` | filial + matrícula do Protheus — B.O. normal |
| Achado só no GIPP antigo | `legacy` | filial/matrícula NULL, `representative_legacy_code` (= `rh_dados.codigo`) e `representative_legacy_name` |
| Marcado "não encontrado" na revisão | `not_found` | sem representante (tudo NULL) |

- Escolha à mão: aba "GIPP antigo" do seletor (`GET /police-reports/legacy-employees?search=&page=&limit=`
  — nome ou matrícula; sem CPF na resposta; `protheus` = a mesma pessoa achada
  no Protheus pelo CPF) e `PUT /:id/representative` com `{ legacy_code }` ou
  `{ not_found: true }` (além do `{ branch_code, registration }` de sempre).
- Validação automática nunca marca "não encontrado": é decisão da revisão.
- O **lançamento** de B.O. não muda (representante do Protheus, obrigatório).
  Na **edição**, B.O. sem representante do Protheus pode ser salvo sem mexer
  nele; escolher um colaborador grava o do Protheus e apaga o do GIPP antigo.
- Listas mostram o nome do GIPP antigo em `representative_name`; o filtro por
  nome também procura em `representative_legacy_name`.
- **Sem PDF**: `ocpp-police-report-migration-without-file.sql` (`file_id_fk`
  NULL em `ocpp_police_reports` + `without_file` na staging). O lançamento
  continua exigindo PDF; na edição, B.O. sem PDF recebe o arquivo normalmente.
- DDL: `ocpp-police-report-migration-legacy-representative.sql` — representante
  NULL em `ocpp_police_reports` + 2 colunas, origem ampliada na staging, e GRANT
  de leitura em `GIPP.rh_dados`/`rh_documentos`. **Rodar antes de subir a API**
  (as listas de B.O. passam a ler `representative_legacy_name`). Desfazer a
  migração não exige voltar o ALTER do B.O.

Regras de furto usadas hoje (natureza ← palavra-chave):

| Palavra-chave | Natureza |
|---|---|
| `furto + tenta + estabelecimento` · `furto + tenta + mercadoria` | Tentativa de furto – Mercadorias |
| `furto + estabelecimento` · `furto + mercadoria` | Furto de Mercadorias |
| `furto` | Furto – Outros (inclusive tentado + "Outros") |

Equivalência de texto maior que 255 caracteres é gravada como começo + hash
(SHA-1) do texto todo.

## Remoção (quando terminar)

As ocorrências migradas ficam (linhas normais de `ocpp_occurrences`).

Backend — apagar a linha `router.use('/ocpp/migration', ...)` e o
`require` em `modules/global/routes.js`, o `lookupUseCases` extra no export
de `ocpp-services.js` (opcional) e:

- `modules/global/ocpp-migration.routes.js`
- `modules/global/controllers/ocpp-migration/` (pasta)
- `modules/global/application/ocpp/migration/` (pasta)
- `modules/global/domain/ocpp/migration/` (pasta)
- `modules/global/infrastructure/ocpp/migration/` (pasta)
- `modules/global/repositories/mysql/ocpp-migration/` (pasta — rodar antes o ROLLBACK dos dois `.sql`)
- `schemas/ocpp-migration.schema.js`
- este documento

Front: a pasta `features/ocpp/migration/`, as entradas `ocpp-occurrence-migration`
e `ocpp-police-report-migration` no catálogo (`entities/service/model/catalog.ts`),
as linhas em `SERVICE_PAGES` e as páginas em `pages/Services/OcppPages.tsx`.

O `cnpj` acrescentado à lista de filiais (`ocpp-protheus.queries`) pode ficar.

## Ano das datas pelo cabeçalho da planilha

Data digitada sem ano ("29/12") o Excel completa com o ano em que foi
digitada — a aba "Ocorrências Lojas 12-2025" chegava com 29/12/2026. A
validação lê o **período** do nome da aba ("12-2025", "12.25", "Dezembro 2025",
"dez-25") e, sem ele, do nome do arquivo ("01.12.25 até 31.12.2025"): data fora
do período cujo dia/mês cabe nele troca **só o ano**; o resto fica como veio
(`sheet-period.rules`). Vale para as planilhas de ocorrências e a de vínculos;
a data bruta (`raw_date`) não muda — a corrigida vai para `occurred_at`.

- Linhas não migradas: basta **Validar** (revalida pendentes, em revisão e
  prontas sem perder correções nem equivalências).
- **Já migradas**: "Revisar datas migradas" (`GET /occurrences/date-fixes`) lista
  as ocorrências cuja data o cabeçalho corrige; `POST /occurrences/date-fixes`
  `{ ids? }` aplica — data da ocorrência e das linhas de histórico que a
  migração criou, mais uma linha "Data corrigida na migração…". Ocorrência cuja
  data foi editada depois da migração (`changed`) ou apagada (`missing`) não é
  tocada. Sem DDL novo.

## Planilha de vínculos ocorrência × B.O.

Terceira importação da tela das planilhas (aba "Vínculos com B.O."). Planilha
`Ocorrência | Loja | Data | Mês | Semana | Natureza | Descrição | BO | Nº do
Boletim de Ocorrência` (Mês e Semana ignoradas; obrigatórias: Loja, Data e Nº
do Boletim). **Nada é criado**: a ocorrência e o B.O. já estão no OCPP; migrar
= preencher `ocpp_police_reports.occurrence_id_fk`.

| Busca | Regra |
|---|---|
| Ocorrência | Mesma loja (equivalência/nome, como nas planilhas) e mesma data; desempata pelo título ("Ocorrência"). Uma só no dia/loja vale com título diferente. Várias → `OCCURRENCE_AMBIGUOUS`; nenhuma → `OCCURRENCE_NOT_FOUND` com sugestões da loja até 3 dias antes/depois. Finalizada → `OCCURRENCE_CLOSED` (reabrir antes) |
| B.O. | Pelo número entre os B.O.s do OCPP (sem pontuação, espaço nem zero à esquerda). Repetido → desempata pela loja, senão `REPORT_AMBIGUOUS`. Não achado → `REPORT_NOT_FOUND`. Já ligado a outra ocorrência → `REPORT_LINKED_ELSEWHERE` |
| Sem número | "BO" = sim → `REPORT_NUMBER_EMPTY`; vazio/não → linha ignorada (`NO_REPORT`) |
| "Aguardando" no número | O B.O. ainda não saiu ("Aguardando B.O. - Renato - 08.06"): não procura B.O. e guarda o texto em `pending_reason` (até 500). Migrar deixa a ocorrência **pendente** (status 2) com esse texto e grava no histórico "Ocorrência marcada como pendente: …" (já pendente com outro texto: "Pendência alterada: …"; mesmo texto: nada muda). Escolher um B.O. na revisão volta a linha a ser vínculo |

**Na revisão** dá para:
- **Buscar** ocorrências (data e/ou número, título ou descrição) e B.O.s (data
  e/ou número, sem pontuação) e escolher — vale só para a linha
  (`GET /links/search/occurrences|reports?date=&search=`, até 30).
- Marcar **"É comentário"** quando o "Nº do B.O." é um texto (`PATCH /:id
  { as_update: true }`): não procura B.O.; migrar grava o texto como
  **atualização** da ocorrência (tipo atualização) na data da linha — também
  em ocorrência finalizada, por ser registro histórico. Escolher um B.O. volta
  a linha a ser vínculo. Tabela já criada: `ocpp-link-migration-as-update.sql`.
- Marcar **"Pendente"** à mão, com um motivo (`PATCH /:id { pending_reason }`;
  vazio desmarca): igual ao "Aguardando…" — migrar deixa a ocorrência
  **pendente** (status 2) com o motivo; finalizada vai para revisão. Exclui o
  "É comentário" (marcar um desmarca o outro); B.O. escolhido vence. Tabela já
  criada: `ocpp-link-migration-manual-pending.sql` (depois do `-as-update`).

Migrar trava o B.O. e a ocorrência (`FOR UPDATE`) e recusa se, desde a
validação, o B.O. ganhou outra ocorrência ou a ocorrência foi finalizada.
Rotas: `/ocpp/migration/links` (summary, import, validate, migrate, retry,
lista, `GET /:id` com `occurrence_options`/`report_options`, `PATCH /:id`
`{ occurrence_id?, police_report_id?, report_number?, date? }`, ignore, restore).
DDL: `ocpp-link-migration-deploy.sql` (exige `pending_reason` em `ocpp_occurrences`; tabela criada antes da pendência: `ALTER TABLE ocpp_link_migration ADD COLUMN pending_reason VARCHAR(500) NULL AFTER police_report_candidates`); remover com `DROP TABLE ocpp_link_migration`.

## Documentos complementares dos B.O.s

Aba "Documentos complementares" da tela dos B.O.s. PDFs com o **código do
B.O. no legado** (`GIPP.gbo.codigo`) e a descrição no nome:
`1234 - Depoimento da testemunha.pdf` (hífen, sublinhado, ponto ou espaço
depois do número; zeros à esquerda saem). O PDF vai para `_files` no envio; o
mesmo arquivo de novo não duplica.

| Situação | Motivo |
|---|---|
| Sem número no início do nome | `NO_CODE` (informe o código na revisão) |
| Código sem B.O. carregado | `REPORT_NOT_FOUND` |
| B.O. ainda não migrado | `REPORT_NOT_MIGRATED` |
| B.O. migrado sem ocorrência | `REPORT_NOT_LINKED` (ligue pela planilha de vínculos e valide de novo — ou escolha a ocorrência na revisão) |
| Ocorrência escolhida não existe | `OCCURRENCE_NOT_FOUND` |

Migrar grava na ocorrência um **comentário** (atualização) com o texto
"<descrição> (documento complementar do B.O. <número>)", na data do B.O., e o
PDF anexado — vale também para ocorrência finalizada (registro histórico).
Rotas: `/ocpp/migration/documents` (summary, `POST /files` até 20 PDFs,
validate, migrate, retry, lista, `GET /:id`, `GET /:id/file`, `PATCH /:id
{ description?, legacy_code?, occurrence_id? }` — `occurrence_id: 0` volta ao
B.O. —, ignore, restore). DDL: `ocpp-document-migration-deploy.sql`; remover com
`DROP TABLE ocpp_document_migration` (os comentários e PDFs ficam).

