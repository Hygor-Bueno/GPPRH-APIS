# ACPP — Análise Comercial Peg Pese

Consultas rápidas do comercial no Consinco: **venda e lucratividade, preço e
margem, concorrência e situação de estoque**. É a camada de dados do assistente
virtual dos compradores: cada rota vira uma "ferramenta" que o assistente (Claude)
chama para responder perguntas como *"como foi a lucratividade do produto X na loja
1 este mês comparado com o mês passado?"*. As mesmas rotas servem às telas do
comercial.

Construído em 08/12/2026, portando a lógica das ferramentas Python do comercial
(`\\10.10.10.191\consinco\Automações`) sem mudar regra de negócio:

| Origem (Python) | O que veio | Onde ficou |
|---|---|---|
| `AnaliseLucratividade/motor/extracao.py` (relatório 16127) | SQL de venda/lucratividade, fonte do dia corrente | `repositories/oracle/acpp.oracle.queries.js` |
| `AnaliseLucratividade/motor/estoque.py` | foto do estoque e classificação | `queries` + `domain/acpp/stock.rules.js` |
| `SimuladorPrecos/sql/*.sql` + `static/index.html` | custo, índices, fórmulas de preço/margem, concorrentes, busca de produto | `queries` + `domain/acpp/price.rules.js` |
| `assistente-comercial/fase1/consultas.py` | agregação com "demais", totais que fecham, validações | `domain/acpp/profitability.shaper.js`, use cases |

Código em `src/modules/global` na convenção da casa (domain / application /
infrastructure). Somente leitura: nenhuma rota escreve no Consinco.

---

## Regras que não podem se perder

1. **Lucratividade não é fórmula nossa.** É o campo `vlrlucratividadeliq` da
   view `CONSINCO.DWV_BASEABCVENDA`, com os critérios do relatório **16127**
   (Análise ABC de Vendas Distribuição): segmentos 1, 6, 7; CGOs 111, 307, 518,
   522, 528, 529, 531, 532; departamentos da análise; lojas 6, 30, 31, 40, 41
   fora. Está em `domain/acpp/acpp.constants.js`. Mudou ali, o número deixa de
   bater com o relatório — só junto com o comercial.
2. **O DW só tem até ontem.** Se o período inclui hoje, o dia corrente vem da
   base produção (`etlv_basevenda` + `etlv_custodia`, mesmas fórmulas do ETL do
   DW) e é somado na mesma chave. A resposta marca o período como
   `"(hoje parcial, até HH:MM)"`.
3. **Trava `srvora01`.** O DSN de produção já caiu no `srvora02`, que tem dados
   antigos — a consulta responde sem erro e com número errado. Cada consulta
   do ACPP confere `SYS_CONTEXT('USERENV','SERVER_HOST')`; se não for o
   esperado, a conexão é descartada do pool e outra é pedida (3 tentativas), senão
   503 `ACPP_WRONG_DB_SERVER`.
4. **Pool Oracle próprio.** Consultas de período inteiro no DW levam dezenas de
   segundos. No pool compartilhado (5 conexões) elas tirariam conexão da busca
   de preço do BPPP, que é tela de loja. O ACPP usa `createOraclePool` com 2
   conexões (`ACPP_ORACLE_POOL_MAX`). Nunca trocar por `oracleQuery`.
5. **"Hoje" é o dia de São Paulo** (`period.rules.localClock`), não o do
   processo — independe de `TZ`.

---

## Rotas

Base: `/api/v1/global/acpp`. Todas GET, sessão por cookie + `ACPP_USE` (ou
`ACPP_MANAGE`). Listas de códigos vão separadas por vírgula (`stores=1,2,3`).
Resposta no padrão da casa: `{ error: false, data }`.

### Cadastros — achar o código

| Rota | Parâmetros | Devolve |
|---|---|---|
| `GET /stores` | — | `stores: [{code, name}]` — lojas da análise |
| `GET /products` | `q` (PLU, EAN/DUN, código interno ou descrição; aceita `%`), `mode` (`auto` padrão, `plu`, `ean`, `internal`, `description`), `limit` ≤ 50 | `products: [{code, description, matched_by, matched_code, pack}]` — uma linha por forma achada (EAN da unidade e DUN da caixa vêm separados, cada um com a sua embalagem) |
| `GET /categories` | `q` (todas as palavras no caminho), `limit` | `categories: [{code, level, name, path}]` |
| `GET /categories/tree` | — | `categories: [{code, parent, level, name, path}]` — árvore inteira, para o seletor da tela |
| `GET /buyers` | `q` opcional | `buyers: [{code, name, active, families}]` |
| `GET /suppliers` | `q` (nome ou código), `limit` | `suppliers: [{code, legal_name, trade_name}]` |

### `GET /profitability`

| Parâmetro | |
|---|---|
| `start`, `end` | obrigatórios, `AAAA-MM-DD`, máx. 92 dias, até hoje |
| `base_start`, `base_end` | período de comparação (os dois ou nenhum; sem sobreposição) |
| `stores` | códigos ou `all` (padrão) |
| `group_by` | `total` (padrão), `channel`, `store`, `category_level1/2/3`, `product`, `supplier`, `buyer`, `month`, `day`, `promotion` |
| `products`, `categories`, `buyers`, `suppliers` | filtros por código (categoria em qualquer nível) |
| `channels` | `pdv`, `b2b`, `ifood`, `ecommerce` |
| `order_by` | `sales` (padrão), `profit`, `margin`, `quantity`, `profit_change`, `margin_change`, `sales_change` (os `*_change` exigem base) |
| `order`, `limit` | `desc`/`asc`; `limit` ausente ou `0` = **todos** os grupos (padrão — a tela ordena, filtra e soma sobre todos); positivo = corta ali e soma o resto em `others`, sem teto |

Resposta: `totals.period` (e `totals.base`) com `sales`, `net_cost`, `taxes`,
`operating_expense`, `profit`, `margin_pct`, `quantity`, `promo_sales`,
`documents`; `change` (`margin_pp`, `profit`, `sales_pct`); com `group_by`,
`groups[]` e, só quando há `limit`, `others` — **os grupos além do limite vêm somados em `others`**, então
`groups + others = totals` sempre. Margem de grupo com venda abaixo de R$ 1 é `null`
(evita % absurdo) e vai para o fim da ordenação.

### `GET /products/:plu/price`

`store` (obrigatório), `pack` (qtd. da embalagem, padrão 1), `price`,
`target_margin`. Devolve custo NF, custo líquido, índices (ICMS, outros
impostos, despesa operacional, comissão), preço normal/promoção com a margem de
cada, margem de cadastro e preço sugerido, preço de margem zero. Com `price`:
margem nesse preço. Com `target_margin`: preço para a margem. **Com os dois:
`reverse_calculation`** — custo NF máximo que o fornecedor pode cobrar.

Para a tela recalcular sozinha (custos e índices editáveis, como no Simulador):
`components` — os 18 componentes na ordem do Consinco, `{key, sign, kind,
value}` (`sign` +1 soma / −1 abate; `kind` `nf` = custo NF, `p` = acompanha o
NF, `''` = fixo); `consinco_net_cost` — custo líquido gravado no Consinco
(`vlrcustoliquido` − verba bonif. + verba acresc.), para conferir com a soma;
`pricing_method` — método de precificação da loja (`L`, `B`...).

### `GET /products/:plu/packages`

Embalagens da família do produto, `packages: [{quantity, name}]`, da menor
para a maior — os valores aceitos em `pack`. 404 se o produto não existe.

Fórmulas (iguais às do Consinco):

```
Custo Líquido = Σ componentes com sinal
T             = (ICMS + Outros Impostos + Desp. Operacional + Comissão) / 100
Margem %      = (Preço × (1 − T) − Custo Líquido) / Preço × 100
Preço         = Custo Líquido / (1 − T − Margem)
```

### `GET /products/:plu/competitors`

`store` (obrigatório), `pack`. Pesquisas de concorrência com validade ≥ hoje,
preço convertido para a embalagem pedida, e a nossa margem a cada preço.

### `GET /stock`

Filtros `products`, `categories`, `buyers`, `suppliers`, `stores`,
`situation`, `limit` (padrão 20, máx. 200). Sem filtro de item (= todas as
categorias), só até 3 lojas (`STOCK_UNFILTERED_MAX_STORES`): a rede inteira
item a item pesaria no Oracle e na memória da API. Foto do estoque de agora
(local LOJA), item a item, em ordem de gravidade, com `summary_by_situation`.

| `situation` | Regra (dias de venda = disponível ÷ venda média/dia) |
|---|---|
| `negative_stock` | estoque < 0 |
| `stockout` | estoque 0 e vendeu nos últimos 30 dias |
| `near_stockout` | menos de 7 dias de venda |
| `expiry_risk` | mais dias de venda que o prazo de validade do cadastro (estimado, sem lotes) |
| `excess` | mais de 90 dias de venda |
| `no_sales` | com estoque e sem venda há mais de 30 dias |
| `normal` | o resto |

Item zerado e parado (fora de linha) só aparece quando o filtro é por produto.

### Erros

| HTTP | `code` | Quando |
|---|---|---|
| 400 | `ACPP_INVALID_PARAM` | parâmetro inválido — a mensagem diz o que corrigir (escrita para o assistente repassar ou corrigir sozinho) |
| 404 | `ACPP_NOT_FOUND` | produto sem custo/preço na loja |
| 503 | `ACPP_WRONG_DB_SERVER` | conexão caiu fora do `srvora01` nas 3 tentativas |
| 504 | `ACPP_QUERY_TIMEOUT` | consulta passou de `ACPP_ORACLE_CALL_TIMEOUT_MS` |
| 503 | `ACPP_BUSY` | fila do Oracle cheia (`slow`: 60 s de espera; `fast`: 20 s) |

---

## Decisões (08/12/2026)

| Pergunta | Decisão |
|---|---|
| Nome / prefixo | ACPP, `/acpp` |
| Quem vê o quê | `ACPP_USE` vê **todos** os compradores, lojas e fornecedores. Restringir o comprador aos próprios dados fica para depois (exige vínculo usuário ↔ `seqcomprador`). |
| Permissões | `ACPP_USE` e `ACPP_MANAGE` (hoje iguais). Não herda de `EPP_USE` como o BPPP: margem é informação do comercial. |
| Oracle | pool próprio (aditivo em `config/oracle.js`: `createOraclePool`), trava de servidor no módulo |
| Nomes da API | parâmetros e chaves em inglês snake_case (como o BPPP); rótulos e mensagens em português |

### Onde o código diverge do Python

1. **Bind variables** para datas e texto (lá eram literais escapados); listas de
   códigos por `buildIntList`.
2. **Período calculado numa view interna** e agrupado fora: expressão com bind
   repetida no `GROUP BY` dá ORA-00979.
3. **Produto sem custo na loja é 404**, não erro de parâmetro.
4. **Códigos de canal** `pdv` (era `loja`) e `other` (era `outros`); situações de
   estoque com código em inglês + `label` em português.
5. **Cache em memória** de lojas e árvore de categorias por 30 min (no Python,
   pela vida do processo).

---

## Relatório de Lucratividade (fila: Excel + PDF)

Porte da "Análise de Lucratividade" em Python (`motor/*.py`, `app.py`) para
gerar Excel e PDF em segundo plano. Roda no worker, não na API.

| Peça | Arquivo | Porte de |
|---|---|---|
| Consultas (venda por folha com origem de validade, clientes B2B, verbas sell out) | `repositories/oracle/acpp.oracle.queries.js` (`buildReport*`) | `extracao.py` |
| Preparação das linhas (DW + hoje, validade, nomes) | `domain/acpp/report/report-data.js` | `extracao.py` |
| Ponte da margem (9 efeitos), produto, fornecedor, canal, categoria, alertas | `domain/acpp/report/margin-bridge.js` | `decomposicao.py` |
| Ofertas de validade/vencimento | `domain/acpp/report/validity.js` | `validade.py` |
| Pedido + leitura + montagem | `application/acpp/report/profitability-report.builder.js` | `gerar.py` |
| Textos (resumo, perguntas, próximos passos) | `domain/acpp/report/report-texts.js`, `report.constants.js` | `textos.py` |
| Planilha (todas as abas, fórmulas e formatos) | `infrastructure/acpp/report/profitability-excel.js` (exceljs) | `planilha.py` |
| PDF (conteúdo → HTML → Puppeteer, gráfico em SVG) | `domain/acpp/report/report-pdf-content.js` + `infrastructure/acpp/report/profitability-pdf.js` | `relatorio_pdf.py` |
| Fila (estados, estimativa, nome do arquivo) | `domain/acpp/report/report-job.rules.js` | `app.py` |
| Casos de uso da API / executor do worker | `application/acpp/report/acpp-report.use-cases.js` / `acpp-report.runner.js` | `app.py` |

- A soma dos 9 efeitos é **exatamente** margem P2 − margem P1 sem B2B (o
  resíduo numérico vai para "Outros"); B2B entra na margem total e é mostrado à
  parte.
- O porte foi conferido contra o motor Python original em 30 conjuntos de dados
  aleatórios (≈160 mil comparações, diferença zero) e entra no smoke contra o
  Consinco real com a mesma referência de 34,45% → 34,60%.
- Diferença do Python: além de loja, categoria e comprador, aceita filtro de
  **produto e fornecedor**. Canal não é filtro: a ponte compara os canais.
- `acppQuery` aceita `{ timeoutMs, signal }`: o relatório usa 30 min por
  consulta (como o SQLcl do Python) e o cancelamento interrompe a consulta no
  banco (`conn.break()`, conexão descartada do pool).
- Planilha e PDF conferidos célula a célula / bloco a bloco contra o Python em
  40 conjuntos aleatórios. Única diferença intencional: o texto do B2B na aba
  Resumo usa vírgula decimal ("19,0"); o Python escrevia "19.0".

### A fila

| Rota | |
|---|---|
| `POST /acpp/reports` | enfileira (body: `stores`, `p1_start`, `p1_end`, `p2_start`, `p2_end`, `categories`, `buyers`, `products`, `suppliers`) — 201 |
| `GET /acpp/reports` | "Análises geradas" de **todos**, com quem pediu, `message` de andamento, `queue_position`, `estimate`, `can_cancel`, `files` |
| `POST /acpp/reports/stock` | enfileira a Análise de Estoque (body: `mode` = `today` ou `compare`, `d1`, `d2`, e os mesmos filtros) — 201 |
| `POST /acpp/reports/:id/cancel` | na fila: cancela na hora; rodando: o worker para em até `ACPP_REPORT_CANCEL_CHECK_SECONDS` |
| `GET /acpp/reports/:id/xlsx` | planilha (download) |
| `GET /acpp/reports/:id/pdf` | PDF no navegador (`?download=1` baixa) |

- Estados: `queued` → `running` → `done` | `error` | `cancelled`;
  `interrupted` = o worker reiniciou no meio (deploy) — a pessoa gera de novo.
- **Todos veem todas** (decisão de 08/12/2026), com o nome de quem pediu.
  Cancelar: quem pediu ou `ACPP_MANAGE`/`SYSTEM_OWNER`.
- Máximo de `ACPP_REPORT_MAX_ACTIVE_PER_USER` (3) na fila/rodando por pessoa → 429.
- Estimativa: menor e maior duração das últimas 15 prontas ("2 a 5 min"); precisa de 2.
- Worker `acpp-report-worker` (PM2, `instances: 1`, `GET_LOCK('acpp_report_worker')`
  segurado a vida toda). Uma análise por vez, na ordem dos pedidos. Ver
  "A trava do worker" abaixo.
- Arquivos pelo **FileService** (desde 09/12/2026): o worker gera planilha e PDF
  em memória e grava os dois em `_files`, módulo `ACPP`
  (`storage/uploads/ACPP/AAAA/MM/DD/<hash>.<ext>`, bind mount, sobrevive a
  rebuild), com as validações de qualquer arquivo (MIME real, varredura de PDF,
  zip bomb, teto de 50 MB). A fila guarda só `xlsx_file_id` / `pdf_file_id`
  (`infrastructure/acpp/report/acpp-report-file.storage.js`). **Nada é apagado
  automaticamente** (decisão de 08/12/2026). O nome de download é montado na
  hora, no formato do Python.
- O módulo `ACPP` é restrito na rota genérica `/files/:fileId`
  (`RESTRICTED_MODULES`): margem é do comercial, os arquivos só saem pelas
  rotas acima, com `ACPP_USE`.
- Sem `_files.id` ou com o arquivo fora do disco, o download responde 410
  `ACPP_REPORT_FILE_GONE` ("gere a análise de novo").
- Cancelar não apaga nada do `_files`: o worker só grava depois da última
  conferência de cancelamento, e não se dá soft-delete em `_files` deduplicado
  por hash (pode ser de outro registro).
- **Por que mudou** (09/12/2026): o worker gravava direto em
  `storage/acpp/reports` e a fila guardava só o nome. O antigo container de
  teste (`acpp-test`, removido) usava o mesmo banco `global` e gerou a análise
  #1 na pasta dele; a produção registrava a análise como pronta e respondia
  410. As análises dessa época se migram com
  `scripts/acpp-migrate-report-files.js` (instruções no cabeçalho).
- **Não suba outro worker contra o banco de produção** (container de teste,
  máquina de desenvolvimento): quem pegar o `GET_LOCK` processa a fila de
  produção com o disco dele.
- Erro de negócio (sem venda, período inválido) aparece para a pessoa; erro
  técnico vira mensagem genérica, com o detalhe em `acpp_reports.error_detail`.
- DDL: `src/modules/global/repositories/mysql/acpp-reports.sql` (rodar uma vez no `global`).
  Tabela criada antes de 09/12/2026: `acpp-reports-file-service.sql` (só
  adiciona `xlsx_file_id` e `pdf_file_id`; as colunas `xlsx_file`/`pdf_file`
  ficam como legado até a migração).
  Tabela criada antes de 11/12/2026: `acpp-reports-stock.sql` (p1 vira
  opcional e entra `summary` JSON) — **antes** do deploy que traz o Estoque.

### Análise de Estoque (mesma fila, `kind = 'stock'`)

Porte da aba "Estoque" da ferramenta Python (`motor/estoque.py`, `app.py`),
com a mesma planilha e o mesmo PDF. Dois modos:

- `today` — só a foto de hoje: vencimentos mais próximos (lotes da
  conferência de recebimento), itens sem venda há mais tempo, ruptura,
  excesso, negativos, outros locais. Na fila: `p1 = NULL`, `p2` = hoje.
- `compare` — hoje + Data 1 x Data 2 (aumentou ou diminuiu, foi quantidade
  ou custo, qual fornecedor entregou mais). Regras do formulário do Python:
  Data 2 até hoje, Data 1 antes da Data 2.

**De onde vem cada data** (`acpp-stock-report.oracle.queries.js`, o
`historico = dw` do Python): data passada → Consinco DW
(`consincodw.fato_estoque`, saldo do local LOJA no fim do dia + custo do
dia), sem pesar na base produção; hoje → base produção (`estqloja` e último
custo de `mrl_custodiaemp`). Entradas entre as datas: DW para os dias
passados (`fato_compra` + `fato_movtoestq`), produção só para o dia de hoje.
O modo `historico = producao` do Python (histórico diário da produção para
datas passadas) não foi portado, de propósito.

- Regras: `domain/acpp/report/stock-report.js` (validade por lote,
  classificação, comparação, resumo); planilha:
  `infrastructure/acpp/report/stock-excel.js`; PDF:
  `domain/acpp/report/stock-pdf-content.js` (mesmo renderizador da
  Lucratividade, com `highlight` de célula).
- O runner escolhe o montador e os renderizadores pela coluna `kind`
  (`kinds` no `AcppReportRunner`); `summary` guarda valor e itens com saldo
  e, na comparação, o valor nas duas datas (`margin0/1` são DECIMAL(12,8) e
  não cabem dinheiro).
- Diferença conhecida: `classifyStock` da tela (`stock.rules.js`) não tem a
  exceção de lote no risco de vencimento; o relatório tem (como o Python).
- Smoke: `scripts/acpp-smoke.js` testa os dois modos (DW x DW e DW x hoje) e
  o acesso a `consincodw.*` — o usuário Oracle da API não lia esse schema antes.

### A trava do worker

`GET_LOCK('acpp_report_worker')` numa conexão dedicada do `poolGlobal`
(`infrastructure/acpp/report/acpp-report-worker.lock.js`). A cada ciclo o
worker confere `IS_USED_LOCK = CONNECTION_ID()`; se a conferência falha, abre
outra conexão e pede a trava de novo.

- **O problema** (08/12/2026): a trava do MySQL é da *sessão*. Numa queda de
  rede o Node fecha o socket, mas o FIN não chega ao servidor, e a sessão
  antiga continua viva segurando a trava até o keepalive TCP do Linux do
  servidor derrubá-la (7200s + 9×75s ≈ 2h11). A queda foi das 23:04 às 23:07;
  a fila ficou parada até 01:17, com o log repetindo "outro worker está com a
  fila" sem outro worker nenhum.
- **A correção** (09/12/2026): o worker guarda o `CONNECTION_ID()` de toda
  sessão sua que segurou (ou pode ter segurado) a trava. Ao reabrir, se o
  `GET_LOCK` falha e `IS_USED_LOCK` devolve exatamente um desses ids, a sessão
  é órfã do próprio worker: ele dá `KILL <id>` pela conexão nova e pede a
  trava de novo, esperando até 5s (o KILL é assíncrono). A fila volta no
  primeiro ciclo depois que a rede volta (~5s), não em 2h.
- **Nunca mata quem não é seu**: id que o processo não guardou é outro worker
  de verdade (log "outro worker está com a fila (sessão N do MySQL)") e
  continua esperando. Também não mata se o MySQL reiniciou depois que o id
  foi guardado (`SHOW GLOBAL STATUS LIKE 'Uptime'` menor que o tempo
  decorrido): o id pode ter sido reaproveitado por outra conexão. Se o KILL
  for recusado, o id continua guardado e tenta no próximo ciclo.
- Se a resposta do próprio `GET_LOCK` se perder, a conexão é destruída (não
  volta ao pool) e o id dela é guardado — o MySQL pode ter concedido a trava a
  ela.
- O mesmo usuário MySQL pode dar `KILL` nas próprias sessões; não precisa de
  `PROCESS`/`CONNECTION_ADMIN`.
- **Keepalive curto foi avaliado e não adotado.** O `enableKeepAlive` do
  mysql2 já vem ligado (atraso inicial = padrão do SO); encurtar o
  `keepAliveInitialDelay` só faz o lado do *Node* perceber a queda mais cedo —
  e o timeout de consulta (15s) já faz isso. Quem segura a trava é a sessão
  no *servidor*, que só cai pelo keepalive do kernel do servidor (sysctl
  `net.ipv4.tcp_keepalive_*` do 10.10.10.99, afeta tudo naquele host) ou por
  `wait_timeout`. Um `wait_timeout` curto na sessão da trava a derrubaria no
  meio de uma análise (a conexão fica ociosa por minutos enquanto o Oracle
  trabalha). Além disso, o keepalive é opção do pool inteiro, compartilhado
  com o resto da API.
- Ao (re)obter a trava, o worker marca as "rodando" órfãs como interrompidas;
  se isso falhar, tenta de novo no ciclo seguinte (antes ficava sem fazer).

---

## Variáveis de ambiente

Todas opcionais (padrões de produção). Credenciais Oracle são as mesmas do
resto da API (`ORACLE_*`).

| Variável | Padrão | |
|---|---|---|
| `ACPP_ORACLE_EXPECTED_HOST` | `srvora01` | servidor aceito; `*` desliga a trava |
| `ACPP_ORACLE_POOL_MAX` | `2` | conexões da fila das análises (`slow`) |
| `ACPP_ORACLE_FAST_POOL_MAX` | `2` | conexões da fila rápida (`fast`: cadastros e simulador) |
| `ACPP_ORACLE_FAST_CALL_TIMEOUT_MS` | `60000` | tempo máximo de uma consulta na fila rápida |
| `ACPP_ORACLE_CALL_TIMEOUT_MS` | `120000` | tempo máximo de uma consulta (rotas) |
| `ACPP_PROFITABILITY_TIMEOUT_MS` | `270000` | tempo máximo da Lucratividade da tela (fica abaixo do `Timeout` do Apache, 300 s; o front espera 285 s). Cancelar ou fechar a tela interrompe a consulta no Oracle |
| `ACPP_REPORT_POLL_SECONDS` | `5` | intervalo em que o worker olha a fila |
| `ACPP_REPORT_CANCEL_CHECK_SECONDS` | `3` | intervalo da conferência de cancelamento |
| `ACPP_REPORT_QUERY_TIMEOUT_MINUTES` | `30` | teto de cada consulta da análise |
| `ACPP_REPORT_MAX_ACTIVE_PER_USER` | `3` | análises na fila/rodando por pessoa |
| `ACPP_REPORT_LIST_LIMIT` | `60` | quantas a lista "Análises geradas" mostra |

---

## Validação antes do deploy

`scripts/acpp-smoke.js` (somente leitura) roda os mesmos casos de uso das rotas
contra o Consinco real, numa imagem descartável — o container em produção não é
tocado. Confere a trava de servidor, o acesso do usuário Oracle da API a cada
view, a **referência da ferramenta Python** (loja 1: 34,45% em 01–10/10/2026 →
34,60% em 01–10/11/2026), tempos e tamanho das respostas. Instruções no
cabeçalho do script.

## Pontas soltas

- **Escopo por comprador** (usuário ↔ `seqcomprador`).
- **Endpoint de chat** com as definições de ferramentas do Claude chamando estes
  casos de uso.
- **Grants:** se o usuário Oracle da API não tiver acesso a alguma view
  (`DWV_*`, `ETLV_*`, `MRL_COTACAO`...), o smoke test lista quais.
- **Estoque** (Fase C) — porte da análise de estoque, depois de aprovada.
