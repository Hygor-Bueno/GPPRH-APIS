'use strict';

/**
 * @fileoverview Casos de uso — ACPP Preço e margem (fórmulas do Simulador de Preços).
 *
 * - `simulatePrice`: custo, índices, preço praticado e margem atual de um
 *   produto numa loja; opcionalmente a margem num preço informado, o preço
 *   para uma margem desejada e, com os dois, o custo NF máximo que o
 *   fornecedor pode cobrar (cálculo reverso).
 * - `competitorPrices`: pesquisas de concorrência ativas, com a margem que
 *   teríamos vendendo a cada preço.
 *
 * @module modules/global/application/acpp/pricing/acpp-pricing.use-cases
 */

const { AppError } = require('../../../../../errors/app.error');
const { paramError } = require('../../../domain/acpp/input.rules');
const { resolveStores } = require('../../../domain/acpp/filter.rules');
const { normalizeSimulationRow, toPackages, toPriceSimulation, toCompetitorPrices } = require('../../../domain/acpp/price.rules');

function _positiveInt(v, name) {
    const n = Number(v);
    if (!Number.isSafeInteger(n) || n <= 0) throw paramError(`${name} deve ser um código numérico.`);
    return n;
}

function _optionalNumber(v, name) {
    if (v === undefined || v === null || v === '') return null;
    const n = Number(v);
    if (!Number.isFinite(n)) throw paramError(`${name} deve ser um número (use ponto como separador decimal).`);
    return n;
}

class AcppPricingUseCases {
    /**
     * @param {{
     *   oracleRepository: import('./ports/oracle-pricing-repository.port').OraclePricingRepositoryPort,
     *   catalog: { validStores: () => Promise<{code:number, name:string}[]> }
     * }} deps
     */
    constructor({ oracleRepository, catalog }) {
        this.oracleRepository = oracleRepository;
        this.catalog = catalog;
    }

    /**
     * Valida produto/loja/embalagem e busca a linha de custo e preço.
     * @private
     * @throws {AppError} 400 parâmetro inválido; 404 produto sem custo/preço na loja
     */
    async _load({ plu, store, pack }) {
        const product = _positiveInt(plu, 'plu');
        const storeCode = _positiveInt(store, 'store');
        resolveStores([storeCode], await this.catalog.validStores());
        const packQty = _optionalNumber(pack, 'pack') ?? 1;
        if (packQty <= 0) throw paramError('pack (quantidade da embalagem) deve ser maior que zero.');

        const [rows, description] = await Promise.all([
            this.oracleRepository.findPriceSimulation(product, storeCode, packQty),
            this.oracleRepository.findProductName(product),
        ]);
        if (!rows.length) {
            throw new AppError(
                `Produto ${product} sem custo/preço na loja ${storeCode} (ou loja inativa).`,
                404,
                { code: 'ACPP_NOT_FOUND' },
            );
        }
        return {
            o: normalizeSimulationRow(rows[0]),
            ctx: { product, description: description || '', store: storeCode, pack: packQty },
        };
    }

    /** GET /acpp/products/:plu/price */
    async simulatePrice({ plu, store, pack, price, targetMargin }) {
        const givenPrice = _optionalNumber(price, 'price');
        const margin = _optionalNumber(targetMargin, 'target_margin');
        if (givenPrice !== null && givenPrice <= 0) throw paramError('price deve ser maior que zero.');
        if (margin !== null && (margin <= -100 || margin >= 100)) {
            throw paramError('target_margin deve estar entre -100 e 100 (%).');
        }
        const { o, ctx } = await this._load({ plu, store, pack });
        return toPriceSimulation(o, { ...ctx, price: givenPrice, targetMargin: margin });
    }

    /**
     * GET /acpp/products/:plu/packages — embalagens da família do produto.
     * @throws {AppError} 404 produto sem embalagem cadastrada
     */
    async packages({ plu }) {
        const product = _positiveInt(plu, 'plu');
        const list = toPackages(await this.oracleRepository.findProductPackages(product));
        if (!list.length) {
            throw new AppError(`Produto ${product} não encontrado ou sem embalagem cadastrada.`, 404, { code: 'ACPP_NOT_FOUND' });
        }
        return { product, packages: list };
    }

    /** GET /acpp/products/:plu/competitors */
    async competitorPrices({ plu, store, pack }) {
        const { o, ctx } = await this._load({ plu, store, pack });
        const rows = await this.oracleRepository.findCompetitorPrices(ctx.product, ctx.store);
        return toCompetitorPrices(rows, o, ctx);
    }
}

module.exports = { AcppPricingUseCases };
