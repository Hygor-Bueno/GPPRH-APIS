'use strict';

/**
 * @fileoverview Monta a análise do relatório de Lucratividade (ACPP): valida o
 * pedido, lê o Consinco e devolve o contexto que a planilha e o PDF usam.
 * Porte de `motor/gerar.py:executar` + `extracao.extrair`.
 *
 * Roda no worker de relatórios (não na API): as consultas somam dois períodos
 * inteiros e podem levar minutos. Até ontem vem do DW; se algum período chega
 * em hoje, a parte de hoje vem da base produção (parcial) e é somada na mesma
 * chave.
 *
 * @module modules/global/application/acpp/report/profitability-report.builder
 */

const { AppError } = require('../../../../../errors/app.error');
const { paramError, parseIdList, titleCase } = require('../../../domain/acpp/input.rules');
const { localClock, validatePeriod, overlaps, contains, periodLabel } = require('../../../domain/acpp/period.rules');
const { resolveStores } = require('../../../domain/acpp/filter.rules');
const {
    REPORT_SEGMENTS, REPORT_CGOS, REPORT_BASE_CATEGORIES, MAX_PERIOD_DAYS,
} = require('../../../domain/acpp/acpp.constants');
const {
    mergeSources, splitValidity, prepareSales, prepareB2b, pivotVerbas,
} = require('../../../domain/acpp/report/report-data');
const { buildProfitabilityAnalysis } = require('../../../domain/acpp/report/profitability-analysis');

/** Tempo máximo de cada consulta do relatório (padrão 30 min, como o SQLcl do Python). */
const DEFAULT_QUERY_TIMEOUT_MS = 30 * 60 * 1000;

const _label = (names, plural) => (names.length <= 3 ? names.join(', ') : `${names.length} ${plural}`);

class ProfitabilityReportBuilder {
    /**
     * @param {{
     *   oracleRepository: import('./ports/oracle-report-repository.port').OracleReportRepositoryPort,
     *   catalog: {
     *     validStores: () => Promise<{code:number, name:string}[]>,
     *     categoryTree: () => Promise<{categories: {code:number, parent:number|null, name:string, path:string}[]}>,
     *     listBuyers: () => Promise<{buyers: {code:number, name:string, active:boolean}[]}>,
     *   },
     *   clock?: () => {date:string, time:string},
     *   queryTimeoutMs?: number,
     * }} deps
     */
    constructor({ oracleRepository, catalog, clock = () => localClock(), queryTimeoutMs = DEFAULT_QUERY_TIMEOUT_MS }) {
        this.oracleRepository = oracleRepository;
        this.catalog = catalog;
        this.clock = clock;
        this.queryTimeoutMs = queryTimeoutMs;
    }

    /**
     * Valida o pedido e resolve nomes (lojas, categorias, compradores) — é o que
     * fica gravado na fila. Mesmas regras do formulário do Python.
     *
     * @param {{
     *   stores?:*, p1Start:string, p1End:string, p2Start:string, p2End:string,
     *   categories?:*, buyers?:*, products?:*, suppliers?:*
     * }} q
     * @throws {AppError} 400 `ACPP_INVALID_PARAM`
     */
    async resolveRequest(q) {
        const today = this.clock().date;
        const p1 = validatePeriod({ start: q.p1Start, end: q.p1End, label: 'período 1', today, maxDays: MAX_PERIOD_DAYS });
        const p2 = validatePeriod({ start: q.p2Start, end: q.p2End, label: 'período 2', today, maxDays: MAX_PERIOD_DAYS });
        if (overlaps(p1, p2)) throw paramError('Os dois períodos não podem se sobrepor.');
        return { ...(await this.resolveScope(q)), p1, p2 };
    }

    /**
     * Lojas, categorias, compradores, produtos e fornecedores do pedido, com os
     * rótulos. Usado também pela Análise de Estoque (mesmo formulário).
     * @param {{stores?:*, categories?:*, buyers?:*, products?:*, suppliers?:*}} q
     * @throws {AppError} 400 `ACPP_INVALID_PARAM`
     */
    async resolveScope(q) {
        const stores = resolveStores(q.stores, await this.catalog.validStores());

        // Categorias: marcar uma categoria vale pelo que está dentro dela. Se a
        // escolha cobre todos os departamentos, é o mesmo que não filtrar.
        let categories = parseIdList(q.categories, 'categories');
        let categoriesLabel = '';
        if (categories) {
            const tree = (await this.catalog.categoryTree()).categories;
            const byCode = new Map(tree.map(c => [c.code, c]));
            const invalid = categories.filter(c => !byCode.has(c));
            if (invalid.length) throw paramError(`Categoria(s) ${invalid.join(', ')} fora da análise. Use a árvore de categorias.`);
            const chosen = new Set(categories);
            const coveredByParent = c => {
                for (let p = byCode.get(c).parent; p !== null && p !== undefined; p = byCode.get(p)?.parent ?? null) {
                    if (chosen.has(p)) return true;
                }
                return false;
            };
            categories = categories.filter(c => !coveredByParent(c));
            const roots = tree.filter(c => c.parent === null).map(c => c.code);
            if (roots.every(r => categories.includes(r))) {
                categories = null;
            } else {
                categoriesLabel = _label(categories.map(c => titleCase(byCode.get(c).name).replace(/ - /g, ' – ')), 'categorias');
            }
        }

        let buyers = parseIdList(q.buyers, 'buyers');
        let buyersLabel = '';
        if (buyers) {
            const list = (await this.catalog.listBuyers()).buyers;
            const byCode = new Map(list.map(b => [b.code, b]));
            const invalid = buyers.filter(b => !byCode.has(b));
            if (invalid.length) throw paramError(`Comprador(es) ${invalid.join(', ')} não encontrado(s).`);
            if (buyers.length >= list.length) {
                buyers = null;
            } else {
                buyersLabel = _label(buyers.map(b => byCode.get(b).name + (byCode.get(b).active ? '' : ' (inativo)')), 'compradores');
            }
        }

        const products = parseIdList(q.products, 'products');
        const suppliers = parseIdList(q.suppliers, 'suppliers');
        return {
            stores: stores.ids,
            storesLabel: stores.label,
            categories,
            categoriesLabel,
            buyers,
            buyersLabel,
            products,
            productsLabel: products ? `${products.length} produto${products.length > 1 ? 's' : ''}` : '',
            suppliers,
            suppliersLabel: suppliers ? `${suppliers.length} fornecedor${suppliers.length > 1 ? 'es' : ''}` : '',
        };
    }

    /**
     * Lê o Consinco e monta a análise.
     *
     * @param {Awaited<ReturnType<ProfitabilityReportBuilder['resolveRequest']>>} request
     * @param {{onProgress?: (message:string) => void, signal?: AbortSignal}} [options]
     * @throws {AppError} 422 `ACPP_REPORT_NO_SALES` se não houver venda nos dois períodos
     */
    async build(request, { onProgress = () => {}, signal } = {}) {
        const now = this.clock();
        const options = { timeoutMs: this.queryTimeoutMs, signal };
        const params = {
            stores: request.stores,
            p1: request.p1,
            p2: request.p2,
            segments: [...REPORT_SEGMENTS],
            cgos: [...REPORT_CGOS],
            baseCategories: [...REPORT_BASE_CATEGORIES],
            categories: request.categories,
            buyers: request.buyers,
            products: request.products,
            suppliers: request.suppliers,
        };
        const repo = this.oracleRepository;

        onProgress('Consultando o banco do Consinco...');
        const [dwSales, dwB2b] = await Promise.all([
            repo.findReportSales({ ...params, source: 'dw' }, options),
            repo.findReportB2bClients({ ...params, source: 'dw' }, options),
        ]);

        const includesToday = contains(request.p1, now.date) || contains(request.p2, now.date);
        let todaySales = [];
        let todayB2b = [];
        if (includesToday) {
            onProgress('O período inclui hoje: lendo a venda de hoje na base produção (parcial)...');
            const todayParams = { ...params, source: 'today', today: now.date };
            [todaySales, todayB2b] = await Promise.all([
                repo.findReportSales(todayParams, options),
                repo.findReportB2bClients(todayParams, options),
            ]);
        }

        const rawSales = mergeSources(dwSales, todaySales, 'sales');
        if (!rawSales.length) {
            throw new AppError('Nenhuma venda encontrada para os filtros escolhidos.', 422, { code: 'ACPP_REPORT_NO_SALES' });
        }
        const { base, validity } = splitValidity(rawSales);
        const sales = prepareSales(base);
        if (!sales.some(r => r.period === 'P1') || !sales.some(r => r.period === 'P2')) {
            throw new AppError('Um dos períodos não tem vendas. Confira as datas.', 422, { code: 'ACPP_REPORT_NO_SALES' });
        }
        const b2bClients = prepareB2b(mergeSources(dwB2b, todayB2b, 'b2b'));

        onProgress('Calculando a análise...');
        const warnings = [];
        let verbas = new Map();
        try {
            verbas = pivotVerbas(await repo.findReportVerbas(params, options));
        } catch (err) {
            if (signal?.aborted) throw err;
            warnings.push(`Não foi possível ler as verbas sell out (${err.message}).`);
        }

        const analysis = buildProfitabilityAnalysis({ sales, validity, verbas });
        const partial = includesToday ? now : null;
        const p1Label = periodLabel(request.p1, partial);
        const p2Label = periodLabel(request.p2, partial);
        const filters = [request.categoriesLabel, request.buyersLabel, request.suppliersLabel, request.productsLabel]
            .filter(Boolean).join(' · ');
        return {
            ...analysis,
            b2bClients,
            verbas,
            warnings,
            partialToday: partial,
            labels: {
                stores: request.storesLabel,
                filters,
                p1: p1Label,
                p2: p2Label,
                title: `Análise de Lucratividade — ${request.storesLabel}${filters ? ` — ${filters}` : ''} — ${p1Label} x ${p2Label}`,
            },
        };
    }
}

module.exports = { ProfitabilityReportBuilder, DEFAULT_QUERY_TIMEOUT_MS };
