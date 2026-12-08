'use strict';

/**
 * @fileoverview Casos de uso — ACPP Estoque.
 *
 * Foto do estoque de hoje (local LOJA), item a item, classificado como na
 * Análise de Estoque: negativo, ruptura, próximo de ruptura, excesso, sem
 * venda, risco de vencimento (estimado) ou normal — com resumo por situação.
 *
 * Sem filtro de item (produto, categoria, comprador ou fornecedor) = todas as
 * categorias, mas só até `STOCK_UNFILTERED_MAX_STORES` lojas: cada loja são
 * dezenas de milhares de itens.
 *
 * @module modules/global/application/acpp/stock/acpp-stock.use-cases
 */

const { paramError, parseIdList, clampInt } = require('../../../domain/acpp/input.rules');
const { localClock } = require('../../../domain/acpp/period.rules');
const { resolveStores } = require('../../../domain/acpp/filter.rules');
const { toStockResult, SITUATION_CODES } = require('../../../domain/acpp/stock.rules');
const { REPORT_BASE_CATEGORIES, DIVISION, STOCK_LIMITS, STOCK_UNFILTERED_MAX_STORES } = require('../../../domain/acpp/acpp.constants');

class AcppStockUseCases {
    /**
     * @param {{
     *   oracleRepository: import('./ports/oracle-stock-repository.port').OracleStockRepositoryPort,
     *   catalog: { validStores: () => Promise<{code:number, name:string}[]> },
     *   clock?: () => {date:string, time:string}
     * }} deps
     */
    constructor({ oracleRepository, catalog, clock = () => localClock() }) {
        this.oracleRepository = oracleRepository;
        this.catalog = catalog;
        this.clock = clock;
    }

    /** GET /acpp/stock */
    async getStockSituation(q) {
        const products = parseIdList(q.products, 'products');
        const categories = parseIdList(q.categories, 'categories');
        const buyers = parseIdList(q.buyers, 'buyers');
        const suppliers = parseIdList(q.suppliers, 'suppliers');
        const situation = q.situation ? String(q.situation).trim() : null;
        if (situation && !SITUATION_CODES.includes(situation)) {
            throw paramError(`situation inválida. Use: ${SITUATION_CODES.join(', ')}.`);
        }

        const stores = resolveStores(q.stores, await this.catalog.validStores());
        if (!(products || categories || buyers || suppliers) && stores.ids.length > STOCK_UNFILTERED_MAX_STORES) {
            throw paramError(
                `Sem filtro de categoria, comprador, fornecedor ou produto, escolha até ${STOCK_UNFILTERED_MAX_STORES} lojas `
                + '(cada loja tem dezenas de milhares de itens). Para a rede inteira, informe ao menos um filtro: '
                + 'products, categories, buyers ou suppliers.',
            );
        }
        const rows = await this.oracleRepository.findStockSnapshot({
            stores: stores.ids,
            baseCategories: [...REPORT_BASE_CATEGORIES],
            division: DIVISION,
            products, categories, buyers, suppliers,
        });

        return toStockResult(rows, {
            storesLabel: stores.label,
            today: this.clock().date,
            limits: { ...STOCK_LIMITS },
            situation,
            limit: clampInt(q.limit, 20, 1, 200),
            hasProductFilter: !!products,
        });
    }
}

module.exports = { AcppStockUseCases };
