# OCPP — Ocorrências e boletins de ocorrência

Acompanhamento geral das ocorrências das lojas, do histórico de ações de cada
uma e dos boletins de ocorrência (B.O.s). Substitui a planilha de ocorrências e
o cadastro de B.O. do GIPP antigo.

Construído em 09/12/2026. Tabelas `ocpp_*` no MySQL `global`; rotas em
`/api/v1/global/ocpp/*`, declaradas direto em `modules/global/routes.js`.

## Tabelas

| Tabela | O que guarda |
|---|---|
| `ocpp_natures` | Catálogo de naturezas. `generates_bo` (informativo, não obriga B.O.), `insurance_covered`, `active`. Sem exclusão. |
| `ocpp_occurrences` | A ocorrência. `status` 0 = em andamento, 1 = finalizada, 2 = pendente (`pending_reason` = o que falta). `resulted_in_criminal_proceedings` = gerou processo (muda enquanto a ocorrência estiver em andamento). |
| `ocpp_occurrence_updates` | Histórico. `update_type` 0 = atualização, 1 = ação (escolhido por quem lança; linha do sistema é 0). Sem exclusão. |
| `ocpp_occurrence_update_media` | Mídias de cada ação (até 10: PDF, imagem ou MP4), em `sort_order`. Tirar uma mídia apaga só o vínculo. |
| `ocpp_police_reports` | B.O. `occurrence_id_fk` NULL = avulso. `nature_id_fk` (mesma lista das ocorrências) obrigatória no lançamento; B.O. antigo pode estar sem. PDF obrigatório no lançamento (B.O. migrado de registro sem documento pode estar sem; anexa-se na edição). Representante = filial + matrícula, obrigatório no lançamento; B.O. migrado pode ter o representante só no GIPP antigo (`representative_legacy_code`/`_name`, nome mostrado no lugar do Protheus) ou nenhum — informa-se depois na edição. DDL: `repositories/mysql/ocpp-police-report-legacy.sql`. |

Filial e colaborador **não** são copiados: guarda-se só a referência ao
Protheus (VARCHAR com zeros à esquerda, `'0202'`, `'002351'`). Nome e demais
dados são lidos ao vivo — filiais em `SYS_COMPANY` (pool `config/protheus`,
cache de 10 min por processo), colaboradores em
`view_employee_with_company_info` (pool `config/sqlserver`). A matrícula só
identifica o colaborador junto com a filial.

## Permissões

| Código | Libera |
|---|---|
| `OCPP_VIEW_OCCURRENCE` | Consultar ocorrências, atualizações e naturezas; ver os B.O.s vinculados a uma ocorrência e abrir o PDF deles |
| `OCPP_CREATE_OCCURRENCE` | Registrar ocorrência nova e lançar atualização (ação) |
| `OCPP_UPDATE_OCCURRENCE` | Editar ocorrência, finalizar/reabrir, marcar processo, corrigir atualização |
| `OCPP_BO_VIEW` | Consultar B.O.s e abrir os PDFs |
| `OCPP_BO_CREATE` | Lançar B.O. |
| `OCPP_BO_UPDATE` | Editar B.O. e vincular/desvincular de ocorrência |
| `OCPP_NATURE_VIEW` | Consultar naturezas |
| `OCPP_NATURE_CREATE` | Cadastrar natureza |
| `OCPP_NATURE_UPDATE` | Editar e ativar/desativar natureza |

Papéis: `OCPP_VIEWER` (VIEW), `OCPP_OPERATOR` (VIEW + CREATE), `OCPP_MANAGER`
(VIEW + CREATE + UPDATE), `OCPP_BO_OPERATOR` (BO_VIEW + BO_CREATE + BO_UPDATE) e
`OCPP_NATURE_MANAGER` (NATURE_VIEW + NATURE_CREATE + NATURE_UPDATE).
Seed: `src/modules/global/repositories/mysql/ocpp-permissions.sql`.

Ocorrências, B.O.s e naturezas são grupos independentes: alguém pode lançar
B.O. sem enxergar ocorrência. Vincular B.O. a ocorrência (no lançamento ou
depois) exige também `OCPP_CREATE_OCCURRENCE`. A lista de naturezas também é
lida por quem tem permissão de ocorrência (filtro e seletor). Acesso geral, sem
filtro por filial.

## Rotas

| Método | Rota | Permissão |
|---|---|---|
| GET | `/natures`, `/natures/:id` | NATURE_VIEW / CREATE / UPDATE, ou qualquer permissão de ocorrência |
| POST | `/natures` | NATURE_CREATE |
| PUT | `/natures/:id` | NATURE_UPDATE |
| PATCH | `/natures/:id/active` | NATURE_UPDATE |
| GET | `/occurrences`, `/occurrences/:id` | VIEW / CREATE / UPDATE_OCCURRENCE |
| POST | `/occurrences` | CREATE_OCCURRENCE |
| PUT | `/occurrences/:id` | UPDATE_OCCURRENCE |
| PATCH | `/occurrences/:id/status` `{ status: 0\|1\|2, reason? }` | UPDATE_OCCURRENCE |
| PATCH | `/occurrences/:id/criminal-proceedings` `{ value }` | UPDATE_OCCURRENCE |
| GET | `/occurrences/:id/updates`, `.../updates/:updateId/media/:mediaId/file` | VIEW / CREATE / UPDATE_OCCURRENCE |
| POST | `/occurrences/:id/updates` (multipart, `files` repetido) | CREATE_OCCURRENCE |
| PUT | `/occurrences/:id/updates/:updateId` (multipart, `files` + `remove_media_ids`) | UPDATE_OCCURRENCE |
| GET | `/police-reports`, `/police-reports/:id` | BO_VIEW / BO_CREATE / BO_UPDATE |
| POST | `/police-reports` (multipart) | BO_CREATE (+ CREATE_OCCURRENCE se vier `occurrence_id`) |
| PUT | `/police-reports/:id` (multipart) | BO_UPDATE |
| PATCH | `/police-reports/:id/occurrence` `{ occurrence_id \| null }` | BO_UPDATE + CREATE_OCCURRENCE |
| GET | `/police-reports/:id/file` | qualquer `OCPP_BO_*`, ou VIEW_OCCURRENCE se vinculado |

Os seletores de filial e de colaborador da tela usam as rotas que já existem no
sistema; o OCPP não tem rota própria para isso. O acesso ao Protheus dentro do
módulo (`sqlserver-ocpp-protheus.directory`) serve só para validar o que é
gravado e para preencher `branch_name` / `representative_name` nas respostas.

## Regras

- **Finalizada só reabre**: não edita dados, não marca/desmarca processo, não
  recebe nem corrige atualização e não recebe B.O. (lançado ou vinculado) —
  409 `OCPP_OCCURRENCE_CLOSED`. Reabrir (`status: 0`) exige `reason`
  (400 `OCPP_REOPEN_REASON_REQUIRED`).
- **Pendente (`status: 2`)**: marcador para achar depois a ocorrência que espera
  algo (ex.: B.O. feito que ainda não chegou). Exige `reason` — o que está
  pendente, até 500 caracteres — que fica em `pending_reason` (400
  `OCPP_PENDING_REASON_REQUIRED`). Continua editável como em andamento (atualizações,
  B.O., "gerou processo"). Pendente com outro texto atualiza o texto. Sai só por
  "resolver pendência" (`status: 0`, `reason` opcional); finalizar direto é 409
  `OCPP_OCCURRENCE_PENDING`. Finalizada não vai para pendente (reabrir antes).
  Filtro `?status=2` na lista. DDL: `repositories/mysql/ocpp-occurrence-pending.sql`.
- **Troca de situação e de "gerou processo" gera linha no histórico** (`update_type` 0), na mesma
  transação, com autor e data. O `UPDATE ... WHERE status = <anterior>` impede
  que dois cliques simultâneos (2 instâncias da API) gravem duas linhas.
- **Atualização** precisa de descrição ou ao menos uma mídia; corrige-se, não se
  exclui, e só até 1 hora depois de gravada (`created_at`): depois, 409
  `OCPP_UPDATE_EDIT_EXPIRED`. A janela é `UPDATE_EDIT_WINDOW_MINUTES` em `ocpp.enums`.
- **Mídias da atualização**: até `MAX_UPDATE_MEDIA` (10) por ação — acima, 400
  `OCPP_UPDATE_MEDIA_LIMIT`. A ação e as mídias são gravadas na mesma transação.
  Na correção, `files` acrescenta no fim e `remove_media_ids` tira (só ids da
  própria ação; outro → 404 `OCPP_UPDATE_MEDIA_NOT_FOUND`). A resposta traz
  `media: [{ id, file_id_fk, file_name, file_type, file_size }]`.
- **Natureza desativada** não entra em ocorrência nova nem em troca de natureza;
  a que a ocorrência já tem continua valendo.
- **Datas do fato** (`occurred_at`, `report_date`, `action_date`) não podem estar
  no futuro (folga de 5 min). Entrada `AAAA-MM-DD` ou `AAAA-MM-DDTHH:mm`.
- **Número de B.O. repetido** não bloqueia: a resposta traz
  `warnings: ['REPORT_NUMBER_EXISTS']`.
- **Tipo de arquivo** é conferido pelos primeiros bytes ANTES do `FileService`
  (B.O.: só PDF; atualização: PDF, imagem ou MP4 — HEIC/MOV ficam de fora), para
  arquivo recusado não ficar em `_files`. Num lote, todos são conferidos antes de
  gravar o primeiro. Trocar ou tirar um anexo não apaga o anterior de `_files`: com a deduplicação
  por hash, o mesmo registro pode estar em uso em outro lugar.
- **Anexos são restritos**: `OCPP` está em `RESTRICTED_MODULES` do
  `files.controller` (o PDF do B.O. tem dados pessoais). Só saem pelas rotas
  `.../file`, sem cache. O `sendFile` atende `Range`: o MP4 toca sem baixar inteiro.
- O nome de filial/representante nas respostas é só exibição: se o Protheus não
  responder, a listagem sai sem ele. A validação de gravação falha.

## Código

```
domain/ocpp/                ocpp.enums, ocpp-access.rules, ocpp.rules (puras, testadas)
application/ocpp/           nature, occurrence, police-report, lookup (+ ports)
infrastructure/ocpp/        repositórios MySQL, diretório Protheus, anexos, ocpp-services
repositories/mysql/         ocpp-*.queries.js, ocpp-permissions.sql
repositories/sqlserver/     ocpp-protheus.queries.js
controllers/ocpp-*.js       schemas/ocpp.schema.js
```

## Pontas soltas

- **Linha automática do histórico pode ser corrigida** como qualquer
  atualização: a tabela não distingue linha do sistema de linha manual. Se
  precisar travar, a saída é uma coluna `is_system TINYINT` e recusar o `PUT`
  nelas.
- **Relatório da seguradora** fica para uma etapa posterior (consulta por
  `insurance_covered = 1`).
- **Migração** da planilha e dos B.O.s do GIPP antigo fica para depois.
