'use strict';

/**
 * @fileoverview Monta a Análise de Estoque em fila (Excel + PDF) do ACPP:
 * valida o pedido, lê o Consinco e devolve o contexto que a planilha e o PDF
 * usam. Porte de `motor/estoque.py:executar` + a validação do formulário do
 * `app.py` (aba "Estoque").
 *
 * Dois modos, como na ferramenta Python:
 *   - `today` — só a foto do estoque de hoje (vencimentos mais próximos,
 *     itens sem venda há mais tempo, ruptura, excesso e negativos);
 *   - `compare` — a foto de hoje + o estoque da Data 1 comparado com o da
 *     Data 2 (aumentou ou diminuiu, foi quantidade ou custo, qual fornecedor
 *     entregou mais).
 *
 * De onde vem cada data: passado → Consinco DW (não pesa na base produção);
 * hoje → base produção. Ver `acpp-stock-report.oracle.queries.js`.
 *
 * Roda SÓ no worker de relatórios.
 *
 * @module modules/global/application/acpp/report/stock-report.builder
 */

const { AppError } = require('../../../../../errors/app.error');
const { paramError } = require('../../../domain/acpp/input.rules');
const { localClock, parseIsoDate, formatBr } = require('../../../domain/acpp/period.rules');
const { REPORT_BASE_CATEGORIES, DIVISION } = require('../../../domain/acpp/acpp.constants');
const {
    DEFAULT_STOCK_REPORT_LIMITS, prepareStockItems, allocateValidity, classifyItems,
    prepareOtherLocations, prepareHistory, compareDates, stockSummary,
} = require('../../../domain/acpp/report/stock-report');

/** Tempo máximo de cada consulta (o DW de um dia inteiro de várias lojas leva minutos). */
const DEFAULT_QUERY_TIMEOUT_MS = 30 * 60 * 1000;

const STOCK_REPORT_MODES = Object.freeze({ TODAY: 'today', COMPARE: 'compare' });

/** Filtro do título, como o `_rotulo_filtro` do Python (+ fornecedor e produto do ACPP). */
function filtersTitle(request) {
    return [
        request.categoriesLabel,
        request.buyersLabel ? `Comprador: ${request.buyersLabel}` : '',
        request.suppliersLabel,
        request.productsLabel,
    ].filter(Boolean).join(' — ');
}

class StockReportBuilder {
    /**
     * @param {{
     *   oracleRepository: {
     *     findStockReportItems: Function, findStockReportLots: Function,
     *     findStockReportOtherLocations: Function, findStockReportHistory: Function,
     *   },
     *   scopeResolver: { resolveScope: (q: object) => Promise<object> },
     *   clock?: () => {date:string, time:string},
     *   queryTimeoutMs?: number,
     *   limits?: {stockout:number, excess:number, noSales:number},
     * }} deps
     */
    constructor({
        oracleRepository, scopeResolver, clock = () => localClock(),
        queryTimeoutMs = DEFAULT_QUERY_TIMEOUT_MS, limits = DEFAULT_STOCK_REPORT_LIMITS,
    }) {
        this.oracleRepository = oracleRepository;
        this.scopeResolver = scopeResolver;
        this.clock = clock;
        this.queryTimeoutMs = queryTimeoutMs;
        this.limits = limits;
    }

    /**
     * Valida o pedido (regras do formulário do Python) e resolve os nomes.
     * `today`: Data 2 = hoje, sem Data 1. `compare`: Data 2 até hoje e Data 1
     * anterior à Data 2.
     *
     * @param {{mode?:string, d1?:string, d2?:string, stores?:*, categories?:*, buyers?:*, products?:*, suppliers?:*}} q
     * @throws {AppError} 400 `ACPP_INVALID_PARAM`
     */
    async resolveRequest(q) {
        const today = this.clock().date;
        const mode = String(q.mode || STOCK_REPORT_MODES.TODAY).trim().toLowerCase();
        if (!Object.values(STOCK_REPORT_MODES).includes(mode)) {
            throw paramError(`Tipo de análise de estoque inválido: "${q.mode}". Use "today" ou "compare".`);
        }
        let d1 = null;
        let d2 = today;
        if (mode === STOCK_REPORT_MODES.COMPARE) {
            d1 = parseIsoDate(q.d1, 'Data 1');
            d2 = parseIsoDate(q.d2 || today, 'Data 2');
            if (d2 > today) throw paramError('A Data 2 não pode ser depois de hoje.');
            if (d1 >= d2) throw paramError('A Data 1 precisa ser anterior à Data 2.');
        }
        const scope = await this.scopeResolver.resolveScope(q);
        return { ...scope, mode, d1, d2 };
    }

    /**
     * Lê o Consinco e monta a análise.
     * @param {Awaited<ReturnType<StockReportBuilder['resolveRequest']>>} request
     * @param {{onProgress?: (message:string) => void, signal?: AbortSignal}} [options]
     * @throws {AppError} 422 `ACPP_REPORT_NO_STOCK` sem nenhum item
     */
    async build(request, { onProgress = () => {}, signal } = {}) {
        const now = this.clock();
        const options = { timeoutMs: this.queryTimeoutMs, signal };
        const scope = {
            stores: request.stores,
            baseCategories: [...REPORT_BASE_CATEGORIES],
            division: DIVISION,
            categories: request.categories,
            buyers: request.buyers,
            products: request.products,
            suppliers: request.suppliers,
        };
        const repo = this.oracleRepository;
        const warnings = [];

        onProgress('Consultando o estoque no Consinco...');
        const rows = await repo.findStockReportItems(scope, options);
        if (!rows.length) {
            throw new AppError('Nenhum item de estoque encontrado para os filtros escolhidos.', 422, { code: 'ACPP_REPORT_NO_STOCK' });
        }

        onProgress('Consultando validades e histórico...');
        const lots = await repo.findStockReportLots(scope, options);
        const items = allocateValidity(prepareStockItems(rows), lots, now.date);

        let others = [];
        try {
            others = prepareOtherLocations(await repo.findStockReportOtherLocations(scope, options));
        } catch (err) {
            if (signal?.aborted) throw err;
            // Informativo: não derruba a análise (como no Python).
            warnings.push(`Não foi possível ler os outros locais de estoque (${err.message}).`);
        }

        let comparison = null;
        if (request.mode === STOCK_REPORT_MODES.COMPARE && request.d1) {
            const source = d => (d < now.date ? 'Consinco DW' : 'base produção');
            onProgress(`Lendo o estoque de ${formatBr(request.d1)} (${source(request.d1)})...`);
            const h1 = prepareHistory(await repo.findStockReportHistory({ ...scope, date: request.d1, today: now.date }, options));
            onProgress(`Lendo o estoque de ${formatBr(request.d2)} (${source(request.d2)}) e as entradas do período...`);
            const h2 = prepareHistory(await repo.findStockReportHistory(
                { ...scope, date: request.d2, today: now.date, entriesSince: request.d1 }, options,
            ));
            comparison = compareDates(h1, h2);
        }

        onProgress('Classificando o estoque...');
        const classified = classifyItems(items, this.limits, now.date);
        const filters = filtersTitle(request);
        const filterPart = filters ? ` — ${filters}` : '';
        const title = comparison && comparison.length
            ? `Comparação de Estoque — ${request.storesLabel}${filterPart} — ${formatBr(request.d1)} x ${formatBr(request.d2)}`
            : `Análise de Estoque — ${request.storesLabel}${filterPart} — ${formatBr(now.date)}`;
        const positive = classified.filter(d => d.stock > 0);

        return {
            title,
            position: `${formatBr(now.date)} ${now.time}`,
            today: now.date,
            limits: this.limits,
            multiStore: new Set(classified.map(d => d.storeName)).size > 1,
            items: classified,
            others,
            comparison,
            dates: comparison ? { d1: request.d1, d2: request.d2 } : null,
            summary: stockSummary(classified, this.limits),
            warnings,
            totals: {
                value: positive.reduce((s, d) => s + d.value, 0),
                items: positive.length,
                v1: comparison ? comparison.reduce((s, r) => s + r.v1, 0) : null,
                v2: comparison ? comparison.reduce((s, r) => s + r.v2, 0) : null,
            },
        };
    }
}

module.exports = { StockReportBuilder, STOCK_REPORT_MODES, DEFAULT_QUERY_TIMEOUT_MS, filtersTitle };
