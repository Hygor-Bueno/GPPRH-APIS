'use strict';

/**
 * @fileoverview Casos de uso — ACPP Lucratividade.
 *
 * Venda, custo, imposto e lucratividade (R$ e %) no período, opcionalmente
 * comparando com um período base, no total ou aberto por canal, loja,
 * categoria, produto, fornecedor, comprador, mês, dia ou oferta.
 *
 * "Lucratividade" aqui NÃO é fórmula nova: é o campo `vlrlucratividadeliq` do
 * DW do Consinco, com os critérios do relatório 16127 — o mesmo número da
 * Análise de Lucratividade em Python. Até ontem vem do DW; se o período inclui
 * hoje, o dia corrente vem da base produção (parcial) e é somado na mesma chave.
 *
 * @module modules/global/application/acpp/profitability/acpp-profitability.use-cases
 */

const { paramError, parseIdList, clampInt } = require('../../../domain/acpp/input.rules');
const { localClock, validatePeriod, overlaps, contains, periodLabel } = require('../../../domain/acpp/period.rules');
const { resolveStores, resolveChannelCgos } = require('../../../domain/acpp/filter.rules');
const { toProfitabilityResult } = require('../../../domain/acpp/profitability.shaper');
const {
    REPORT_SEGMENTS, REPORT_CGOS, REPORT_BASE_CATEGORIES, MAX_PERIOD_DAYS,
    GROUP_BY, ORDER_BY, ORDER_BY_NEEDS_BASE, PROFITABILITY_CRITERIA,
} = require('../../../domain/acpp/acpp.constants');

/**
 * Quantos grupos mandar. Sem `limit` (ou 0): todos — cortar e somar o resto em
 * `others` fazia a tela ordenar, filtrar e somar sobre parte dos grupos.
 * Com `limit` positivo (ex.: o assistente pedindo um "top 10"), corta e soma
 * o resto em `others`, sem teto.
 */
function groupLimit(value) {
    const n = clampInt(value, 0, 0, Number.MAX_SAFE_INTEGER);
    return n > 0 ? n : Infinity;
}

class AcppProfitabilityUseCases {
    /**
     * @param {{
     *   oracleRepository: import('./ports/oracle-profitability-repository.port').OracleProfitabilityRepositoryPort,
     *   catalog: { validStores: () => Promise<{code:number, name:string}[]> },
     *   clock?: () => {date:string, time:string}
     * }} deps
     */
    constructor({ oracleRepository, catalog, clock = () => localClock() }) {
        this.oracleRepository = oracleRepository;
        this.catalog = catalog;
        this.clock = clock;
    }

    /**
     * @param {{
     *   stores?:*, start:string, end:string, baseStart?:string, baseEnd?:string,
     *   groupBy?:string, products?:*, categories?:*, buyers?:*, suppliers?:*, channels?:*,
     *   orderBy?:string, order?:string, limit?:number|string
     * }} q - `limit` ausente ou 0 = todos os grupos (padrão: a tela soma e
     *   ordena por conta própria, e grupo cortado viraria número irreal).
     * @param {{signal?: AbortSignal}} [options] - abortar (a tela cancelou ou
     *   fechou) interrompe a consulta no Oracle e libera a conexão do pool.
     * @throws {AppError} 400 `ACPP_INVALID_PARAM` com a correção esperada
     */
    async getProfitability(q, { signal } = {}) {
        const now = this.clock();
        const today = now.date;
        const groupBy = q.groupBy || 'total';
        const orderBy = q.orderBy || 'sales';
        const order = String(q.order || 'desc').toLowerCase() === 'asc' ? 'asc' : 'desc';

        if (!GROUP_BY.includes(groupBy)) {
            throw paramError(`group_by inválido: "${groupBy}". Use: ${GROUP_BY.join(', ')}.`);
        }
        if (!ORDER_BY.includes(orderBy)) {
            throw paramError(`order_by inválido: "${orderBy}". Use: ${ORDER_BY.join(', ')}.`);
        }

        const period = validatePeriod({ start: q.start, end: q.end, label: 'período', today, maxDays: MAX_PERIOD_DAYS });
        let base = null;
        if (q.baseStart || q.baseEnd) {
            if (!(q.baseStart && q.baseEnd)) throw paramError('Para comparar, informe base_start e base_end.');
            base = validatePeriod({ start: q.baseStart, end: q.baseEnd, label: 'período base', today, maxDays: MAX_PERIOD_DAYS });
            if (overlaps(period, base)) {
                throw paramError('O período e o período base se sobrepõem; escolha datas sem sobreposição.');
            }
        }
        if (groupBy !== 'total' && ORDER_BY_NEEDS_BASE.includes(orderBy) && !base) {
            throw paramError(`order_by=${orderBy} precisa de um período base (base_start/base_end).`);
        }

        const validStores = await this.catalog.validStores();
        const stores = resolveStores(q.stores, validStores);
        const params = {
            stores: stores.ids,
            period,
            base,
            segments: [...REPORT_SEGMENTS],
            cgos: resolveChannelCgos(q.channels, REPORT_CGOS),
            baseCategories: [...REPORT_BASE_CATEGORIES],
            groupBy,
            products: parseIdList(q.products, 'products'),
            categories: parseIdList(q.categories, 'categories'),
            buyers: parseIdList(q.buyers, 'buyers'),
            suppliers: parseIdList(q.suppliers, 'suppliers'),
        };

        // Até ontem: DW. Hoje (se o período pedir): base produção, em paralelo.
        const includesToday = contains(period, today) || contains(base, today);
        const [dwRows, todayRows] = await Promise.all([
            this.oracleRepository.sumProfitability({ ...params, source: 'dw' }, { signal }),
            includesToday
                ? this.oracleRepository.sumProfitability({ ...params, source: 'today', today }, { signal })
                : Promise.resolve([]),
        ]);

        const partial = includesToday ? now : null;
        return toProfitabilityResult([...dwRows, ...todayRows], {
            storesLabel: stores.label,
            periodLabel: periodLabel(period, partial),
            basePeriodLabel: base ? periodLabel(base, partial) : null,
            groupBy,
            orderBy,
            order,
            limit: groupLimit(q.limit),
            storeNames: new Map(validStores.map(s => [s.code, s.name])),
            criteria: PROFITABILITY_CRITERIA,
        });
    }
}

module.exports = { AcppProfitabilityUseCases };
