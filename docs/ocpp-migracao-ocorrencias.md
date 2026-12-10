# OCPP — Migração temporária das planilhas de ocorrências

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

## Remoção (quando terminar)

As ocorrências migradas ficam (linhas normais de `ocpp_occurrences`).

Backend — apagar a linha `router.use('/ocpp/migration/occurrences', ...)` e o
`require` em `modules/global/routes.js`, o `lookupUseCases` extra no export
de `ocpp-services.js` (opcional) e:

- `modules/global/ocpp-migration.routes.js`
- `modules/global/controllers/ocpp-migration/` (pasta)
- `modules/global/application/ocpp/migration/` (pasta)
- `modules/global/domain/ocpp/migration/` (pasta)
- `modules/global/infrastructure/ocpp/migration/` (pasta)
- `modules/global/repositories/mysql/ocpp-migration/` (pasta — rodar antes o ROLLBACK do `.sql`)
- `schemas/ocpp-migration.schema.js`
- este documento

Front: a pasta `features/ocpp/migration/`, a entrada `ocpp-occurrence-migration`
no catálogo (`entities/service/model/catalog.ts`), a linha em `SERVICE_PAGES`
e a página em `pages/Services/OcppPages.tsx`.
