/**
 * @fileoverview Roteador da suite ACPP — Análise Comercial Peg Pese.
 *
 * Consultas rápidas do comercial no Consinco: venda e lucratividade, preço e
 * margem, concorrência e situação de estoque. É a base do assistente virtual
 * dos compradores (cada rota vira uma "ferramenta" que o assistente chama) e
 * das telas do comercial.
 *
 * Montado pelo `routes.js` do global sob `/acpp`. Toda rota é GET, exige
 * sessão (`authMiddleware`) e permissão `ACPP_*` (`canAny`). Exceção: a fila de
 * análises (`/acpp/reports`), que enfileira e cancela por POST — quem consulta
 * o Consinco e gera os arquivos é o worker `acpp-report-worker`.
 *
 * | Pergunta                                     | Rota                                  |
 * |----------------------------------------------|---------------------------------------|
 * | qual o código da loja/produto/categoria...?  | `GET /acpp/stores`, `/products`, `/categories`, `/buyers`, `/suppliers` |
 * | quanto vendeu / lucrou, comparado com...?    | `GET /acpp/profitability`             |
 * | qual a margem nesse preço / que preço dá X%? | `GET /acpp/products/:plu/price`       |
 * | quanto o concorrente está cobrando?          | `GET /acpp/products/:plu/competitors` |
 * | tem ruptura / excesso / vencimento?          | `GET /acpp/stock`                     |
 * | análise completa de lucratividade (Excel+PDF)| `POST /acpp/reports` (fila)           |
 *
 * ─── Regras que não podem se perder ──────────────────────────────────────────
 * - Somente leitura. Nenhuma rota escreve no Consinco.
 * - Lucratividade = `vlrlucratividadeliq` do DW com os critérios do relatório
 *   16127 (`domain/acpp/acpp.constants.js`). Não inventar fórmula.
 * - Oracle pelo pool PRÓPRIO do ACPP, com trava `srvora01`
 *   (`repositories/oracle/acpp.oracle.connection.js`) — nunca pelo
 *   `oracleQuery` compartilhado com o BPPP.
 *
 * Detalhes: `docs/acpp.md`.
 *
 * @module modules/global/acpp.routes
 */

const express = require('express');

const router = express.Router();

const catalogController = require('./controllers/acpp-catalog.controller');
const profitabilityController = require('./controllers/acpp-profitability.controller');
const pricingController = require('./controllers/acpp-pricing.controller');
const stockController = require('./controllers/acpp-stock.controller');
const reportController = require('./controllers/acpp-report.controller');

const authMiddleware = require('../../middlewares/auth.middleware');
const { asyncHandler } = require('../../middlewares/async-handler.middleware');
const { validate } = require('../../middlewares/validate.middleware');
const { canAny } = require('../../middlewares/permission.middleware');
const { CAN_READ } = require('./domain/acpp/acpp-access.rules');
const {
    searchSchema, productSearchSchema, buyersSchema, profitabilitySchema, productParamsSchema,
    priceSchema, competitorsSchema, stockSchema,
    reportCreateSchema, reportStockCreateSchema, reportParamsSchema, reportFileQuerySchema,
} = require('../../schemas/acpp.schema');

// ─── Cadastros (achar o código) ──────────────────────────────────────────────

/**
 * @route GET /acpp/stores
 * @description Lojas da análise (ativas, sem CD/escritório). Códigos aceitos em `stores`.
 * @access ACPP_USE
 */
router.get('/stores',
    authMiddleware, canAny(CAN_READ),
    asyncHandler(catalogController.listStores));

/**
 * @route GET /acpp/products
 * @description Busca produto por PLU, EAN/DUN, código interno ou descrição
 * (`q`; aceita `%` como no Consinco). `mode` restringe onde procurar
 * (`auto`, `plu`, `ean`, `internal`, `description`). Devolve o PLU (`code`),
 * o código achado (`matched_code`) e a embalagem dele (`pack`, EAN/DUN).
 * @access ACPP_USE
 */
router.get('/products',
    authMiddleware, canAny(CAN_READ), validate(productSearchSchema, 'query'),
    asyncHandler(catalogController.searchProducts));

/**
 * @route GET /acpp/categories
 * @description Busca categoria em qualquer nível pelo nome; todas as palavras
 * de `q` precisam aparecer no caminho ("bebidas cerveja").
 * @access ACPP_USE
 */
router.get('/categories',
    authMiddleware, canAny(CAN_READ), validate(searchSchema, 'query'),
    asyncHandler(catalogController.searchCategories));

/**
 * @route GET /acpp/categories/tree
 * @description Árvore inteira das categorias da análise (`code`, `parent`,
 * `level`, `name`, `path`) — para a tela montar o seletor de categorias.
 * @access ACPP_USE
 */
router.get('/categories/tree',
    authMiddleware, canAny(CAN_READ),
    asyncHandler(catalogController.categoryTree));

/**
 * @route GET /acpp/buyers
 * @description Compradores com famílias vinculadas (ativos primeiro); `q` filtra pelo nome.
 * @access ACPP_USE
 */
router.get('/buyers',
    authMiddleware, canAny(CAN_READ), validate(buyersSchema, 'query'),
    asyncHandler(catalogController.listBuyers));

/**
 * @route GET /acpp/suppliers
 * @description Fornecedores principais de alguma família, por nome ou código (`q`).
 * @access ACPP_USE
 */
router.get('/suppliers',
    authMiddleware, canAny(CAN_READ), validate(searchSchema, 'query'),
    asyncHandler(catalogController.searchSuppliers));

// ─── Venda e lucratividade ──────────────────────────────────────────────────

/**
 * @route GET /acpp/profitability
 * @description Venda, custo, imposto e lucratividade (R$ e %) entre `start` e
 * `end` (máx. 92 dias), opcionalmente comparando com `base_start`/`base_end`,
 * no total ou aberto por `group_by`. Grupos além de `limit` vêm somados em
 * `others` (os totais sempre fecham). Se o período inclui hoje, o dia é parcial.
 * @access ACPP_USE
 */
router.get('/profitability',
    authMiddleware, canAny(CAN_READ), validate(profitabilitySchema, 'query'),
    asyncHandler(profitabilityController.getProfitability));

// ─── Preço e concorrência ───────────────────────────────────────────────────

/**
 * @route GET /acpp/products/:plu/packages
 * @description Embalagens da família do produto (`quantity`, `name`), da menor
 * para a maior — valores aceitos em `pack`.
 * @access ACPP_USE
 */
router.get('/products/:plu/packages',
    authMiddleware, canAny(CAN_READ), validate(productParamsSchema, 'params'),
    asyncHandler(pricingController.productPackages));

/**
 * @route GET /acpp/products/:plu/price
 * @description Custo, índices, preço e margem do produto na loja (`store`).
 * `price` → margem nesse preço; `target_margin` → preço para essa margem; os
 * dois juntos → custo NF máximo que o fornecedor pode cobrar.
 * @access ACPP_USE
 */
router.get('/products/:plu/price',
    authMiddleware, canAny(CAN_READ),
    validate(productParamsSchema, 'params'), validate(priceSchema, 'query'),
    asyncHandler(pricingController.simulatePrice));

/**
 * @route GET /acpp/products/:plu/competitors
 * @description Preços de concorrentes com pesquisa dentro da validade, e a
 * nossa margem se vendêssemos a cada um deles.
 * @access ACPP_USE
 */
router.get('/products/:plu/competitors',
    authMiddleware, canAny(CAN_READ),
    validate(productParamsSchema, 'params'), validate(competitorsSchema, 'query'),
    asyncHandler(pricingController.competitorPrices));

// ─── Estoque ────────────────────────────────────────────────────────────────

/**
 * @route GET /acpp/stock
 * @description Situação do estoque de hoje (local LOJA) por item: negativo,
 * ruptura, próximo de ruptura, excesso, sem venda, risco de vencimento.
 * Exige ao menos um filtro: `products`, `categories`, `buyers` ou `suppliers`.
 * @access ACPP_USE
 */
router.get('/stock',
    authMiddleware, canAny(CAN_READ), validate(stockSchema, 'query'),
    asyncHandler(stockController.getStockSituation));

// ─── Análise de Lucratividade (fila: Excel + PDF) ───────────────────────────

/**
 * @route POST /acpp/reports
 * @description Enfileira a análise de Lucratividade completa (porte da
 * ferramenta Python): lojas, dois períodos e filtros opcionais de categoria,
 * comprador, fornecedor e produto. 201 com a análise `queued`. Cada pessoa
 * tem no máximo `ACPP_REPORT_MAX_ACTIVE_PER_USER` na fila ou rodando (429).
 * @access ACPP_USE
 */
router.post('/reports',
    authMiddleware, canAny(CAN_READ), validate(reportCreateSchema, 'body'),
    asyncHandler(reportController.createReport));

/**
 * @route POST /acpp/reports/stock
 * @description Enfileira a Análise de Estoque (Excel + PDF, porte da
 * ferramenta Python). `mode=today`: só o estoque de hoje (vencimentos,
 * sem venda, ruptura, excesso, negativos). `mode=compare`: hoje + Data 1 x
 * Data 2 (`d1`, `d2`). Data passada é lida do Consinco DW; hoje, da base
 * produção. Mesmos filtros e o mesmo limite por pessoa do POST /reports.
 * @access ACPP_USE
 */
router.post('/reports/stock',
    authMiddleware, canAny(CAN_READ), validate(reportStockCreateSchema, 'body'),
    asyncHandler(reportController.createStockReport));

/**
 * @route GET /acpp/reports
 * @description "Análises geradas" — de todos, com quem pediu, andamento,
 * posição na fila, estimativa de tempo e `can_cancel`.
 * @access ACPP_USE
 */
router.get('/reports',
    authMiddleware, canAny(CAN_READ),
    asyncHandler(reportController.listReports));

/**
 * @route POST /acpp/reports/:id/cancel
 * @description Na fila: cancela na hora. Rodando: o worker para em segundos.
 * Só quem pediu (ou `ACPP_MANAGE`).
 * @access ACPP_USE
 */
router.post('/reports/:id/cancel',
    authMiddleware, canAny(CAN_READ), validate(reportParamsSchema, 'params'),
    asyncHandler(reportController.cancelReport));

/**
 * @route GET /acpp/reports/:id/xlsx
 * @description Planilha da análise pronta (download).
 * @access ACPP_USE
 */
router.get('/reports/:id/xlsx',
    authMiddleware, canAny(CAN_READ), validate(reportParamsSchema, 'params'),
    asyncHandler(reportController.downloadXlsx));

/**
 * @route GET /acpp/reports/:id/pdf
 * @description PDF da análise pronta; abre no navegador (`?download=1` baixa).
 * @access ACPP_USE
 */
router.get('/reports/:id/pdf',
    authMiddleware, canAny(CAN_READ),
    validate(reportParamsSchema, 'params'), validate(reportFileQuerySchema, 'query'),
    asyncHandler(reportController.downloadPdf));

module.exports = router;
