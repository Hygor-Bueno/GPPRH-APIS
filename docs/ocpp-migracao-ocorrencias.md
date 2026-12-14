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
**nome** (sem acento/caixa) nas 10 primeiras linhas de cada aba; ordem e
colunas extras não importam. Linha totalmente vazia é pulada.

## Como cada coluna vira ocorrência

| Planilha | Destino | Regra |
|---|---|---|
| Data | `occurred_at` (00:00) | Data do Excel, serial ou `DD/MM/AAAA`. Vazia, inválida ou futura → `DATE_INVALID` |
| Loja | `branch_code` | Chave = só o nome (sem "peg pese", número, endereço). Equivalência manual → senão nome de UMA filial do Protheus. Nenhuma → `BRANCH_UNMAPPED`; várias → `BRANCH_AMBIGUOUS` |
| Natureza | `nature_id_fk` | Equivalência manual → senão título igual (normalizado). Senão `NATURE_UNMAPPED`. Natureza inativa vale (é histórico) |
| Título | `title` | 3 a 250 caracteres, senão `TITLE_INVALID` |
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
(mesmas do bloco acima, mais `POST /load`, `POST /files` e `PUT /:id/representative`).

1. **Carregar do legado** — `INSERT IGNORE ... SELECT` de `GIPP.gbo` (precisa de
   `SELECT` em `GIPP.gbo` para o usuário do `poolGlobal`). Rodar de novo só traz códigos novos.
2. **Enviar PDFs** (até 20 por requisição; a tela manda em lotes) — dígitos antes do primeiro hífen do nome =
   `codigo` (`1-boletim de ocorrência`, `12 - Boletim de Ocorrencia`). Gravados pelo
   armazenamento do OCPP (`_files`, módulo OCPP), como no cadastro. Reenviar troca o PDF.
3. **Validar** — por linha:

| Legado | Destino | Regra |
|---|---|---|
| `n_boletim` | `report_number` | Texto sem letra/dígito ("." "-") = vazio → `NUMBER_EMPTY` |
| `iniciado_em` | `report_date` | Inválida/futura → `DATE_INVALID` |
| `vitima`, depois `local` | `branch_code` | Equivalência da vítima (texto inteiro) → na vítima: CNPJ de UMA filial (`M0_CGC`), nome de UMA filial contido no texto, **palavra-chave de loja** (ex.: "av interlagos" → 0101). Se a vítima não der UMA loja, o mesmo no `local` (endereço). Senão `BRANCH_UNMAPPED`/`_AMBIGUOUS` |
| `natureza` | `nature_id_fk` | Equivalência → título igual → **palavras-chave** (FURTO, ROUBO...; cadastradas na tela). Palavras para naturezas diferentes → `NATURE_AMBIGUOUS` |
| `representante` | filial + matrícula | CPF válido no texto → Protheus (um só); senão nome completo igual a UM colaborador. Senão `REPRESENTATIVE_UNRESOLVED` (escolher pelo `Employees`) |
| PDF | `file_id_fk` | Sem PDF → `PDF_MISSING` |

Decisões: sem representante, loja ou PDF a linha **fica em revisão** (nada
migra incompleto). O B.O. migrado é **avulso** (sem ocorrência).

DDL: `repositories/mysql/ocpp-migration/ocpp-police-report-migration-deploy.sql`
(depois do das ocorrências — amplia o `kind` de `ocpp_migration_map`). Quem já
tinha rodado o deploy antes do `local` roda `ocpp-police-report-migration-local.sql`
e clica em "Carregar do legado" de novo (só preenche o local das linhas já carregadas).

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
