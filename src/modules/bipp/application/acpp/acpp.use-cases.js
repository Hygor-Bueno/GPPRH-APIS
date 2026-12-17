'use strict';

/**
 * @fileoverview Casos de uso do app ACPP no BIPP — lucratividade do Consinco
 * lida do mart (`acpp.fact_sales`), sem tocar no Oracle.
 *
 * Os números são os da rota ao vivo `/acpp/profitability` (critérios do
 * relatório 16127, `vlrlucratividadeliq` do DW): conferido em 16/12/2026,
 * dezembro de 1 a 15, departamento 1405 — venda, custo, imposto, despesa,
 * lucro, quantidade e venda em promoção bateram centavo a centavo.
 *
 * Diferenças em relação à rota ao vivo:
 * - o mart vai até ONTEM (o DW também); o dia corrente continua no ACPP;
 * - não há "documentos" (cupons/notas distintos): não somam de um nível para
 *   outro e exigiriam guardar cada cupom (decisão de 16/12/2026);
 * - não há limite de 92 dias: o mart é agregado por dia e o DuckDB lê só os
 *   meses do filtro.
 *
 * Respostas em cache pela versão da carga (`generated_at` do manifesto).
 *
 * @module modules/bipp/application/acpp/acpp.use-cases
 */

const { buildWhere, cacheKey, CHANNELS } = require('./acpp-filters');
const { resolveLevels, pivotSelect, describeDimensions, MEASURES, MAX_ROWS } = require('./acpp-pivot');

const DATASET = 'acpp';

/** Margem em % (lucro ÷ venda); venda simbólica (< R$ 1) não tem margem, como no ACPP. */
const margin = (profit, sales) => (Math.abs(sales) >= 1 ? Number(((profit / sales) * 100).toFixed(2)) : null);
const change = (current, base) => (base ? Number((((current - base) / Math.abs(base)) * 100).toFixed(2)) : null);

class AcppUseCases {
    /**
     * @param {Object} deps
     * @param {(sql: string, params?: any[]) => Promise<Object[]>} deps.query
     * @param {(dataset: string) => Promise<Object|null>} deps.readManifest
     * @param {{ wrap: (key: string, fn: () => Promise<any>) => Promise<any> }} [deps.cache]
     */
    constructor({ query, readManifest, cache }) {
        this.query = query;
        this.readManifest = readManifest;
        this.cache = cache || { wrap: (key, fn) => fn() };
    }

    /** Consulta sobre a visão filtrada `f`. */
    q(f, body, opts = {}) {
        const where = buildWhere(f, opts);
        return this.query(`WITH f AS (SELECT * FROM acpp.fact_sales ${where.sql})\n${body}`, where.params);
    }

    /** Versão da carga + cache por (nome, versão, filtros). */
    async cached(name, key, build) {
        const manifest = await this.readManifest(DATASET);
        if (!manifest) return { version: null };
        const version = manifest.generated_at;
        return this.cache.wrap(`${DATASET}:${name}:${version}:${key}`, async () => ({ version, ...(await build()) }));
    }

    /** Listas para os filtros da tela e o intervalo de datas do mart. */
    async getFilters() {
        return this.cached('filters', '', async () => {
            const [stores, departments, categories, buyers, [range]] = await Promise.all([
                this.query(`SELECT store_id::INTEGER AS id, store_name AS name, in_analysis
                              FROM acpp.dim_store
                             WHERE store_id IN (SELECT DISTINCT store_id FROM acpp.fact_sales)
                             ORDER BY id`),
                this.query(`SELECT DISTINCT cat1_id::INTEGER AS id, cat1_name AS name
                              FROM acpp.fact_sales ORDER BY name`),
                this.query(`SELECT DISTINCT cat2_id::INTEGER AS id, cat2_name AS name, cat1_id::INTEGER AS cat1_id
                              FROM acpp.fact_sales WHERE cat2_id IS NOT NULL ORDER BY name`),
                this.query(`SELECT DISTINCT buyer_id::INTEGER AS id, buyer_name AS name
                              FROM acpp.fact_sales WHERE buyer_id IS NOT NULL ORDER BY name`),
                this.query(`SELECT strftime(min(sale_date), '%Y-%m-%d') AS first_date,
                                   strftime(max(sale_date), '%Y-%m-%d') AS last_date
                              FROM acpp.fact_sales`),
            ]);
            return {
                stores, departments, categories, buyers,
                channels: CHANNELS.filter(c => c !== 'other'),
                first_date: range?.first_date ?? null,
                last_date: range?.last_date ?? null,
            };
        });
    }

    /**
     * KPIs do recorte e, se houver período base, a variação contra ele.
     *
     * @param {Object} f - `parseFilters`
     * @param {{from: string, to: string}|null} base - período base (opcional)
     */
    async getSummary(f, base = null) {
        const key = cacheKey({ f, base });
        return this.cached('summary', key, async () => {
            // approx_count_distinct (HyperLogLog): ~1-2% de erro, mas 6x mais rápido e sem
            // memória proporcional ao período — o count DISTINCT em 9 anos levava ~9 s.
            const totals = `SELECT ${MEASURES}, approx_count_distinct(product_id)::INTEGER AS products FROM f`;
            const [[current], baseRows] = await Promise.all([
                this.q(f, totals),
                base ? this.q(f, totals, { period: base }) : Promise.resolve([null]),
            ]);
            const shape = (t) => (t ? {
                ...t,
                margin_pct: margin(t.profit, t.sales),
                promo_share_pct: t.sales ? Number(((t.promo_sales / t.sales) * 100).toFixed(2)) : null,
            } : null);
            const period = shape(current);
            const basePeriod = shape(baseRows[0]);
            return {
                period,
                base: basePeriod,
                change: basePeriod ? {
                    sales_pct: change(period.sales, basePeriod.sales),
                    profit_pct: change(period.profit, basePeriod.profit),
                    qty_pct: change(period.qty, basePeriod.qty),
                    margin_pp: period.margin_pct !== null && basePeriod.margin_pct !== null
                        ? Number((period.margin_pct - basePeriod.margin_pct).toFixed(2)) : null,
                } : null,
            };
        });
    }

    /**
     * Linhas agrupadas pelos níveis escolhidos, no nível mais fundo (a tela
     * monta a árvore e soma para cima).
     *
     * @param {Object} f - `parseFilters`
     * @param {string} dims - níveis por vírgula, na ordem
     */
    async getPivot(f, dims) {
        const levels = resolveLevels(dims);
        const key = `${levels.map(l => l.id).join('>')}:${cacheKey(f)}`;
        return this.cached('pivot', key, async () => {
            const rows = await this.q(f, pivotSelect(levels));
            const truncated = rows.length > MAX_ROWS;
            return {
                levels: levels.map(l => ({ id: l.id, name: l.name, filter: l.filter ?? null })),
                available: describeDimensions(),
                truncated,
                rows: truncated ? rows.slice(0, MAX_ROWS) : rows,
            };
        });
    }
}

module.exports = { AcppUseCases, margin };
