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
| `ocpp_occurrences` | A ocorrência. `status` 0 = em andamento, 1 = finalizada. `resulted_in_criminal_proceedings` = virou processo (muda enquanto a ocorrência estiver em andamento). |
| `ocpp_occurrence_updates` | Histórico de ações. Anexo opcional (`file_id_fk`). Sem exclusão. |
| `ocpp_police_reports` | B.O. `occurrence_id_fk` NULL = avulso. PDF obrigatório. Representante = filial + matrícula. |

Filial e colaborador **não** são copiados: guarda-se só a referência ao
Protheus (VARCHAR com zeros à esquerda, `'0202'`, `'002351'`). Nome e demais
dados são lidos ao vivo — filiais em `SYS_COMPANY` (pool `config/protheus`,
cache de 10 min por processo), colaboradores em
`view_employee_with_company_info` (pool `config/sqlserver`). A matrícula só
identifica o colaborador junto com a filial.

`file_id_fk` é `INT UNSIGNED` porque `_files.id` é.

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
| PATCH | `/occurrences/:id/status` `{ status, reason? }` | UPDATE_OCCURRENCE |
| PATCH | `/occurrences/:id/criminal-proceedings` `{ value }` | UPDATE_OCCURRENCE |
| GET | `/occurrences/:id/updates`, `.../updates/:updateId/file` | VIEW / CREATE / UPDATE_OCCURRENCE |
| POST | `/occurrences/:id/updates` (multipart) | CREATE_OCCURRENCE |
| PUT | `/occurrences/:id/updates/:updateId` (multipart) | UPDATE_OCCURRENCE |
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
- **Troca de situação e de "virou processo" gera linha no histórico**, na mesma
  transação, com autor e data. O `UPDATE ... WHERE status = <anterior>` impede
  que dois cliques simultâneos (2 instâncias da API) gravem duas linhas.
- **Atualização** precisa de descrição ou anexo; corrige-se, não se exclui, e só
  até 1 hora depois de gravada (`created_at`): depois, 409 `OCPP_UPDATE_EDIT_EXPIRED`.
  A janela é `UPDATE_EDIT_WINDOW_MINUTES` em `ocpp.enums`.
- **Natureza desativada** não entra em ocorrência nova nem em troca de natureza;
  a que a ocorrência já tem continua valendo.
- **Datas do fato** (`occurred_at`, `report_date`, `action_date`) não podem estar
  no futuro (folga de 5 min). Entrada `AAAA-MM-DD` ou `AAAA-MM-DDTHH:mm`.
- **Número de B.O. repetido** não bloqueia: a resposta traz
  `warnings: ['REPORT_NUMBER_EXISTS']`.
- **Tipo de arquivo** é conferido pelos primeiros bytes ANTES do `FileService`
  (B.O.: só PDF; atualização: PDF ou imagem), para arquivo recusado não ficar em
  `_files`. Trocar o anexo não apaga o anterior de `_files`: com a deduplicação
  por hash, o mesmo registro pode estar em uso em outro lugar.
- **Anexos são restritos**: `OCPP` está em `RESTRICTED_MODULES` do
  `files.controller` (o PDF do B.O. tem dados pessoais). Só saem pelas rotas
  `.../file`, sem cache.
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
