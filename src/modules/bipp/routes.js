/**
 * @fileoverview Roteador do BIPP — BI Peg Pese, substituto do Qlik Sense.
 *
 * Lê o mart Parquet gerado pelo ETL `gipp-bipp-etl` (servidor 192.168.0.99,
 * cargas disparadas pelo agendador `bipp-etl-agent`, configurado na tela
 * "Cargas") por um DuckDB em memória e trancado
 * (`infrastructure/duckdb-mart.client.js`).
 *
 * Roda em PROCESSO PRÓPRIO (`server.bipp.js`, serviço `api-bipp` do compose),
 * não dentro do `api-gipp-enterprises`: um problema no DuckDB não derruba o
 * backend interno. Montado sob `/bipp` por `app.bipp.js`.
 *
 * | Rota                               | Acesso            | O que faz                              |
 * |------------------------------------|-------------------|----------------------------------------|
 * | `GET   /bipp/health`               | público           | DuckDB de pé + versão de cada dataset   |
 * | `GET   /bipp/apps`                 | sessão            | apps que a pessoa pode abrir (menu)    |
 * | `GET   /bipp/gapp/summary`         | espaço do GAPP    | KPIs gerais do GAPP, sem filtro        |
 * | `GET   /bipp/gapp/filters`         | espaço do GAPP    | opções dos filtros da tela             |
 * | `GET   /bipp/gapp/assets`          | espaço do GAPP    | pasta Ativo Fixo                       |
 * | `GET   /bipp/gapp/expenses`        | espaço do GAPP    | pasta Despesas                         |
 * | `GET   /bipp/gapp/fuel`            | espaço do GAPP    | pasta Despesas Combustível             |
 * | `GET   /bipp/gapp/maintenance`     | espaço do GAPP    | pasta Manutenção Detalhada             |
 * | `GET   /bipp/gapp/fines`           | espaço do GAPP    | pasta Multa Detalhada                  |
 * | `GET   /bipp/gapp/pivot`           | espaço do GAPP    | tabela dinâmica (níveis à escolha)     |
 * | `GET   /bipp/acpp/filters`         | espaço do ACPP    | opções dos filtros da lucratividade    |
 * | `GET   /bipp/acpp/summary`         | espaço do ACPP    | KPIs (e variação contra período base)  |
 * | `GET   /bipp/acpp/pivot`           | espaço do ACPP    | tabela dinâmica (paginada com `page`)  |
 * | `GET   /bipp/acpp/pivot/export`    | espaço do ACPP    | CSV/XLSX do pivô (chave, desligada)    |
 * | `GET   /bipp/cbpp/filters`         | espaço do CBPP    | lojas, fornecedores e datas da CBS     |
 * | `GET   /bipp/cbpp/summary`         | espaço do CBPP    | números da CBS e apontamentos          |
 * | `GET   /bipp/cbpp/issues`          | espaço do CBPP    | detalhe de um apontamento (paginado)   |
 * | `GET   /bipp/admin/spaces`         | BIPP_MANAGE       | espaços, apps e papéis de cada espaço  |
 * | `POST  /bipp/admin/spaces`         | BIPP_MANAGE       | cria espaço (e a permissão dele)       |
 * | `PATCH /bipp/admin/spaces/:id`     | BIPP_MANAGE       | renomeia / ativa / desativa espaço     |
 * | `PATCH /bipp/admin/apps/:code`     | BIPP_MANAGE       | move app de espaço, ativa / desativa   |
 * | `GET   /bipp/admin/loads`          | BIPP_MANAGE       | cargas do ETL: situação, última, próxima |
 * | `GET   /bipp/admin/loads/runs`     | BIPP_MANAGE       | execuções de um dia (padrão hoje)      |
 * | `GET   /bipp/admin/loads/runs/:id/log` | BIPP_MANAGE   | log de uma execução                    |
 * | `POST  /bipp/admin/loads/runs/:id/cancel` | BIPP_MANAGE | cancela pedido que não começou       |
 * | `PATCH /bipp/admin/loads/:code`     | BIPP_MANAGE       | liga/desliga, horário, janela          |
 * | `POST  /bipp/admin/loads/:code/run` | BIPP_MANAGE       | rodar agora (fila do agendador)        |
 *
 * ─── Regras que não podem se perder ──────────────────────────────────────────
 * - Somente leitura no mart. Ele chega como bind mount `:ro` e o DuckDB não
 *   enxerga nenhum outro arquivo.
 * - Nada de SQL vindo do cliente: cada rota tem a sua consulta fixa, e valores
 *   do usuário entram só como parâmetro (`$1`).
 * - Cliente que fecha a conexão cancela as consultas dele (decisão H1,
 *   `infrastructure/request-signal.js`): saem da fila ou são interrompidas.
 * - Acesso a app = espaço (`BIPP_SPACE_<CODE>`) pela gestão de acessos de
 *   sempre — não existe tabela de membros (ver `domain/bipp-access.rules.js`).
 * - Diferença deliberada do Qlik: seguro fora da fato de ativo (ver
 *   `application/gapp/gapp.use-cases.js`).
 *
 * @module modules/bipp/routes
 */

const express = require('express');

const router = express.Router();

const healthController = require('./controllers/bipp-health.controller');
const catalogController = require('./controllers/bipp-catalog.controller');
const gappController = require('./controllers/gapp.controller');
const acppController = require('./controllers/acpp.controller');
const cbppController = require('./controllers/cbpp.controller');
const loadsController = require('./controllers/bipp-loads.controller');

const authMiddleware = require('../../middlewares/auth.middleware');
const { asyncHandler } = require('../../middlewares/async-handler.middleware');
const { validate } = require('../../middlewares/validate.middleware');
const { canAny } = require('../../middlewares/permission.middleware');
const { requireApp } = require('./middlewares/require-app.middleware');
const { requireEnabled } = require('./middlewares/require-enabled.middleware');
const { CAN_ADMINISTER } = require('./domain/bipp-access.rules');
const { catalog, pivotConfig } = require('./infrastructure/bipp-services');
const { bindRequestSignal } = require('./infrastructure/request-signal');
const {
    spaceCreateSchema, spaceUpdateSchema, spaceParamsSchema, appUpdateSchema, appParamsSchema,
    gappSheetQuerySchema, gappPivotQuerySchema, gappExpenseItemsQuerySchema,
    acppSummaryQuerySchema, acppPivotQuerySchema, acppPivotExportQuerySchema,
    cbppQuerySchema, cbppIssuesQuerySchema,
    loadParamsSchema, loadUpdateSchema, loadRunsQuerySchema, loadRunParamsSchema,
} = require('../../schemas/bipp.schema');

// Cancelamento (H1): conexão fechada antes da resposta → as consultas desta
// requisição saem da fila ou são interrompidas no DuckDB.
router.use(bindRequestSignal);

// ─── Serviço ─────────────────────────────────────────────────────────────────

/**
 * @route GET /bipp/health
 * @description Saúde do serviço e versão (`generated_at`) de cada dataset.
 * @access público
 */
router.get('/health', asyncHandler(healthController.getHealth));

// ─── Menu ────────────────────────────────────────────────────────────────────

/**
 * @route GET /bipp/apps
 * @description Apps que a pessoa logada pode abrir, com o espaço e a data da
 * última carga. Lista vazia = sem acesso a nenhum espaço.
 * @access sessão
 */
router.get('/apps',
    authMiddleware,
    asyncHandler(catalogController.listApps));

// ─── App GAPP ────────────────────────────────────────────────────────────────

/**
 * @route GET /bipp/gapp/summary
 * @description KPIs gerais do GAPP: ativos (quantidade, valor de compra, idade
 * média) e despesas (total, desconto, por tipo).
 * @access espaço do app GAPP (BIPP_SPACE_*), BIPP_USE ou BIPP_MANAGE
 */
router.get('/gapp/summary',
    authMiddleware, requireApp('gapp', catalog),
    asyncHandler(gappController.getSummary));

/**
 * @route GET /bipp/gapp/filters
 * @description Listas para os filtros: empresas, lojas, classes, tipos de
 * despesa, motoristas, placas, anos de compra e de despesa.
 * @access espaço do app GAPP
 */
router.get('/gapp/filters',
    authMiddleware, requireApp('gapp', catalog),
    asyncHandler(gappController.getFilters));

/*
 * Pastas. Mesmos filtros em todas (query string, listas por vírgula):
 *   company, store, class, asset, status, plate, type, driver,
 *   year, month, date_from, date_to (AAAA-MM-DD), page, page_size (máx. 200)
 * Em Ativo Fixo, ano/mês/data são da COMPRA; nas de despesa, da DESPESA.
 * Resposta em cache pela versão da carga (campo `version`).
 */
const SHEETS = {
    assets: 'getAssets',
    expenses: 'getExpenses',
    fuel: 'getFuel',
    maintenance: 'getMaintenance',
    fines: 'getFines',
};

for (const [path, handler] of Object.entries(SHEETS)) {
    router.get(`/gapp/${path}`,
        authMiddleware, requireApp('gapp', catalog), validate(gappSheetQuerySchema, 'query'),
        asyncHandler(gappController[handler]));
}

/**
 * @route GET /bipp/gapp/pivot
 * @description Tabela dinâmica: linhas agrupadas pelos níveis de `dims` (ex.:
 * `type,company,asset_type,asset`), na visão `scope` (expense | asset), com
 * os mesmos filtros das pastas. Níveis só da lista branca de `gapp-pivot.js`.
 * @access espaço do app GAPP
 */
router.get('/gapp/pivot',
    authMiddleware, requireApp('gapp', catalog), validate(gappPivotQuerySchema, 'query'),
    asyncHandler(gappController.getPivot));

/**
 * @route GET /bipp/gapp/expense-items?expense=ID
 * @description Peças e serviços de um lançamento de manutenção — o nível
 * abaixo de "Lançamento" na tabela dinâmica.
 * @access espaço do app GAPP
 */
router.get('/gapp/expense-items',
    authMiddleware, requireApp('gapp', catalog), validate(gappExpenseItemsQuerySchema, 'query'),
    asyncHandler(gappController.getExpenseItems));

// ─── App ACPP (lucratividade do Consinco) ────────────────────────────────────

/*
 * Filtros (query string, listas por vírgula): store, channel, cat1, cat2,
 * cat3, buyer, supplier, product, promo (S|N), year, month, date_from,
 * date_to (AAAA-MM-DD). Sem `store`, valem as lojas da análise do ACPP.
 */

/**
 * @route GET /bipp/acpp/filters
 * @description Lojas, departamentos, categorias, compradores, canais, o
 * intervalo de datas do mart e `export_enabled` (boolean: exportação do pivô
 * ligada, `BIPP_ACPP_EXPORT_ENABLED`).
 * @access espaço do app ACPP (BIPP_SPACE_*), BIPP_USE ou BIPP_MANAGE
 */
router.get('/acpp/filters',
    authMiddleware, requireApp('acpp', catalog),
    asyncHandler(acppController.getFilters));

/**
 * @route GET /bipp/acpp/summary
 * @description Venda, custo, impostos, lucratividade, margem e quantidade do
 * recorte; com `base_from`/`base_to`, também o período base e a variação.
 * @access espaço do app ACPP
 */
router.get('/acpp/summary',
    authMiddleware, requireApp('acpp', catalog), validate(acppSummaryQuerySchema, 'query'),
    asyncHandler(acppController.getSummary));

/**
 * @route GET /bipp/acpp/pivot
 * @description Tabela dinâmica: linhas agrupadas pelos níveis de `dims` (ex.:
 * `cat1,cat2,product`), da lista branca de `acpp-pivot.js`.
 * Com `page` (D17): página do nível materializado (`page_size` 50, máx. 200),
 * `sort`/`dir` da lista branca, `q` ("contém" no rótulo, sem acento), `total`
 * do nível, `filtered` e `version` (versão antiga fora do cache → 409
 * `BIPP_VERSION_CHANGED`). Nível acima de `BIPP_PIVOT_MAX_ROWS` → 422
 * `BIPP_PIVOT_TOO_LARGE`. Sem `page`: a resposta de antes + `total` (D23).
 * @access espaço do app ACPP
 */
router.get('/acpp/pivot',
    authMiddleware, requireApp('acpp', catalog), validate(acppPivotQuerySchema, 'query'),
    asyncHandler(acppController.getPivot));

/**
 * @route GET /bipp/acpp/pivot/export
 * @description Todas as linhas do recorte do pivô (mesmos filtros, níveis,
 * `sort`, `dir`, `q` e `version` da tela), em `format` = csv | xlsx, escritas
 * em fluxo. XLSX com linha de total e aba "Sobre"; CSV sem total e protegido
 * contra fórmula. Uma por vez (`BIPP_EXPORT_MAX_CONCURRENT`).
 * DESLIGADA por padrão (`BIPP_ACPP_EXPORT_ENABLED`, D19: só depois das
 * pendências 3 e 4 do ACPP): desligada = 404 de rota inexistente.
 * @access espaço do app ACPP
 */
router.get('/acpp/pivot/export',
    requireEnabled(() => pivotConfig.exportEnabled),
    authMiddleware, requireApp('acpp', catalog), validate(acppPivotExportQuerySchema, 'query'),
    asyncHandler(acppController.exportPivot));

// ─── App CBPP (apuração da CBS, Consinco) ────────────────────────────────────

/*
 * Filtros (query string): store e supplier (listas por vírgula), date_from e
 * date_to (AAAA-MM-DD; emissão na entrada, movimento na saída).
 */

/**
 * @route GET /bipp/cbpp/filters
 * @description Lojas, fornecedores e o intervalo de datas do mart.
 * @access espaço do app CBPP (BIPP_SPACE_*), BIPP_USE ou BIPP_MANAGE
 */
router.get('/cbpp/filters',
    authMiddleware, requireApp('cbpp', catalog),
    asyncHandler(cbppController.getFilters));

/**
 * @route GET /bipp/cbpp/summary
 * @description CBS das compras e das saídas, os apontamentos do recorte (título,
 * área, situação, quantidade e valor) e as alíquotas cadastradas erradas.
 * @access espaço do app CBPP
 */
router.get('/cbpp/summary',
    authMiddleware, requireApp('cbpp', catalog), validate(cbppQuerySchema, 'query'),
    asyncHandler(cbppController.getSummary));

/**
 * @route GET /bipp/cbpp/issues?rule=CODIGO&source=entry|sale
 * @description Detalhe de um apontamento, por página: item a item (nota, chave,
 * produto) ou agrupado (`group` = store | supplier | product); `q` busca em
 * fornecedor, produto, NCM, nota, chave e loja.
 * @access espaço do app CBPP
 */
router.get('/cbpp/issues',
    authMiddleware, requireApp('cbpp', catalog), validate(cbppIssuesQuerySchema, 'query'),
    asyncHandler(cbppController.getIssues));

// ─── Administração (BIPP_MANAGE) ─────────────────────────────────────────────

/**
 * @route GET /bipp/admin/spaces
 * @description Espaços com seus apps e os papéis que têm a permissão de cada
 * um; apps sem espaço em `unassigned_apps`.
 * @access BIPP_MANAGE
 */
router.get('/admin/spaces',
    authMiddleware, canAny(CAN_ADMINISTER),
    asyncHandler(catalogController.listSpaces));

/**
 * @route POST /bipp/admin/spaces
 * @description Cria o espaço e a permissão `BIPP_SPACE_<CODE>` dele (mesma
 * transação). Quem entra no espaço é decidido na gestão de acessos.
 * @access BIPP_MANAGE
 */
router.post('/admin/spaces',
    authMiddleware, canAny(CAN_ADMINISTER), validate(spaceCreateSchema),
    asyncHandler(catalogController.createSpace));

/**
 * @route PATCH /bipp/admin/spaces/:id
 * @description Renomeia, descreve, ativa ou desativa um espaço. Espaço inativo
 * some do menu de quem entra só por ele.
 * @access BIPP_MANAGE
 */
router.patch('/admin/spaces/:id',
    authMiddleware, canAny(CAN_ADMINISTER),
    validate(spaceParamsSchema, 'params'), validate(spaceUpdateSchema),
    asyncHandler(catalogController.updateSpace));

/**
 * @route PATCH /bipp/admin/apps/:code
 * @description Move o app de espaço (`space_id`; 0 = sem espaço), renomeia,
 * ativa ou desativa.
 * @access BIPP_MANAGE
 */
router.patch('/admin/apps/:code',
    authMiddleware, canAny(CAN_ADMINISTER),
    validate(appParamsSchema, 'params'), validate(appUpdateSchema),
    asyncHandler(catalogController.updateApp));

// ─── Cargas do ETL (BIPP_MANAGE) ─────────────────────────────────────────────
// A API só grava configuração e pedido no MySQL; quem roda é o agendador do
// ETL no servidor (`bipp-etl-agent`). Esta API nunca fala com o Docker.

/**
 * @route GET /bipp/admin/loads
 * @description Cargas com situação (rodando, na fila, erro, atrasada,
 * desligada, ok), última execução, última boa, próxima e se o agendador está
 * no ar.
 * @access BIPP_MANAGE
 */
router.get('/admin/loads',
    authMiddleware, canAny(CAN_ADMINISTER),
    asyncHandler(loadsController.overview));

/**
 * @route GET /bipp/admin/loads/runs
 * @description Execuções pedidas num dia (`date`, padrão hoje), de todas as
 * cargas ou de uma (`load`). Sem o log — ele vem pela rota abaixo.
 * @access BIPP_MANAGE
 */
router.get('/admin/loads/runs',
    authMiddleware, canAny(CAN_ADMINISTER), validate(loadRunsQuerySchema, 'query'),
    asyncHandler(loadsController.listRuns));

/**
 * @route GET /bipp/admin/loads/runs/:id/log
 * @description Log de uma execução (o agendador grava a cada ~10 s enquanto
 * ela roda; log grande guarda só o fim).
 * @access BIPP_MANAGE
 */
router.get('/admin/loads/runs/:id/log',
    authMiddleware, canAny(CAN_ADMINISTER), validate(loadRunParamsSchema, 'params'),
    asyncHandler(loadsController.getRunLog));

/**
 * @route POST /bipp/admin/loads/runs/:id/cancel
 * @description Cancela uma execução que ainda está na fila. Carga rodando não
 * se interrompe pela tela.
 * @access BIPP_MANAGE
 */
router.post('/admin/loads/runs/:id/cancel',
    authMiddleware, canAny(CAN_ADMINISTER), validate(loadRunParamsSchema, 'params'),
    asyncHandler(loadsController.cancelRun));

/**
 * @route PATCH /bipp/admin/loads/:code
 * @description Liga/desliga, horário diário (`run_at` HH:MM) e janela de
 * regravação (`refresh_days`, só nas cargas que têm). Vale na próxima volta
 * do agendador.
 * @access BIPP_MANAGE
 */
router.patch('/admin/loads/:code',
    authMiddleware, canAny(CAN_ADMINISTER),
    validate(loadParamsSchema, 'params'), validate(loadUpdateSchema),
    asyncHandler(loadsController.updateLoad));

/**
 * @route POST /bipp/admin/loads/:code/run
 * @description Rodar agora: põe a carga na fila do agendador (409 se ela já
 * estiver na fila ou rodando).
 * @access BIPP_MANAGE
 */
router.post('/admin/loads/:code/run',
    authMiddleware, canAny(CAN_ADMINISTER), validate(loadParamsSchema, 'params'),
    asyncHandler(loadsController.requestRun));

module.exports = router;
