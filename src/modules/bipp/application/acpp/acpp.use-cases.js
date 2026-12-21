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
 * Tabela dinâmica (D17–D23, 2026-12-18): o nível é materializado uma vez por
 * (versão, níveis, filtros) num cache PRÓPRIO, limitado por linhas
 * (`pivotCache`), e não no cache das pastas. Ordem, filtro de rótulo e páginas
 * saem da memória (`acpp-pivot.js`). A `version` amarra as páginas a um
 * retrato: versão antiga ainda no cache → serve o retrato antigo; fora dele →
 * 409 `BIPP_VERSION_CHANGED`.
 *
 * @module modules/bipp/application/acpp/acpp.use-cases
 */

const { buildWhere, cacheKey, CHANNELS } = require('./acpp-filters');
const {
    resolveLevels, levelSelect, describeDimensions, describeLevels, buildLevel, buildView, pageOf, resolveSort,
    createViewCache, normalizeText, versionChangedError, margin, MEASURES, MAX_ROWS, DEFAULT_PIVOT_MAX_ROWS,
    DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE,
} = require('./acpp-pivot');

const DATASET = 'acpp';

const change = (current, base) => (base ? Number((((current - base) / Math.abs(base)) * 100).toFixed(2)) : null);

class AcppUseCases {
    /**
     * @param {Object} deps
     * @param {(sql: string, params?: any[]) => Promise<Object[]>} deps.query
     * @param {(dataset: string) => Promise<Object|null>} deps.readManifest
     * @param {{ wrap: (key: string, fn: () => Promise<any>) => Promise<any> }} [deps.cache] - pastas (KPIs, filtros)
     * @param {{ wrap: Function, peek: (key: string) => Promise<any>|undefined }} [deps.pivotCache] - níveis do pivô
     * @param {number} [deps.pivotMaxRows] - teto de linhas de um nível (`BIPP_PIVOT_MAX_ROWS`)
     * @param {number} [deps.viewCacheSize] - visões ordenadas/filtradas guardadas
     */
    constructor({ query, readManifest, cache, pivotCache, pivotMaxRows = DEFAULT_PIVOT_MAX_ROWS, viewCacheSize = 30 }) {
        this.query = query;
        this.readManifest = readManifest;
        this.cache = cache || { wrap: (key, fn) => fn() };
        this.pivotCache = pivotCache || { wrap: (key, fn) => fn(), peek: () => undefined };
        this.pivotMaxRows = pivotMaxRows;
        this.views = createViewCache(viewCacheSize);
        this.levelSeq = 0;
    }

    /** Consulta sobre a visão filtrada `f`. */
    q(f, body, opts = {}) {
        const where = buildWhere(f, opts);
        return this.query(`WITH f AS (SELECT * FROM acpp.fact_sales ${where.sql})\n${body}`, where.params);
    }

    /**
     * Versão da carga + cache por (nome, versão, filtros). Carga nova (ou volta
     * para a anterior) descarta as respostas das outras versões; `current`
     * relê o manifesto servido agora para separar troca de pedido atrasado
     * (achados P2 e A4). O cache dos
     * níveis do pivô NÃO descarta: a versão antiga continua servindo a quem
     * está paginando nela até sair pelo peso (D21: 409 só quando já saiu).
     */
    async cached(name, key, build) {
        const manifest = await this.readManifest(DATASET);
        if (!manifest) return { version: null };
        const version = manifest.generated_at;
        return this.cache.wrap(`${DATASET}:${name}:${version}:${key}`,
            async () => ({ version, ...(await build()) }),
            { scope: DATASET, version, current: async () => (await this.readManifest(DATASET))?.generated_at ?? null });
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

    /** Consulta o nível inteiro (com o total) e materializa. 422 acima do teto. */
    async materializeLevel(f, levels, dataAte) {
        const rows = await this.q(f, levelSelect(levels, this.pivotMaxRows));
        this.levelSeq += 1;
        return buildLevel(rows, levels, { maxRows: this.pivotMaxRows, uid: this.levelSeq, dataAte });
    }

    /**
     * Nível materializado da versão pedida (ou da atual).
     * - sem `requested` ou igual à atual → do cache, ou materializa (1 consulta);
     * - versão antiga ainda no cache → o retrato antigo, sem consulta;
     * - versão antiga fora do cache → 409 `BIPP_VERSION_CHANGED`.
     *
     * @returns {Promise<{ version: string, level: Object }|null>} null = mart não publicado
     */
    async getPivotLevel(f, levels, requested = null) {
        const manifest = await this.readManifest(DATASET);
        if (!manifest) return null;
        const current = manifest.generated_at;
        const keyOf = version => `${DATASET}:pivot-level:${version}:${levels.map(l => l.id).join('>')}:${cacheKey(f)}`;

        if (requested && requested !== current) {
            const kept = this.pivotCache.peek(keyOf(requested));
            if (!kept) throw versionChangedError();
            try {
                return { version: requested, level: await kept };
            } catch (error) {
                // O retrato antigo era de outro cliente, que desistiu: não dá para refazê-lo.
                if (error?.code === 'BIPP_CANCELLED') throw versionChangedError();
                throw error;
            }
        }

        const level = await this.pivotCache.wrap(keyOf(current),
            () => this.materializeLevel(f, levels, manifest.data_ate ?? null));
        return { version: current, level };
    }

    /**
     * Nível + visão ordenada/filtrada (mesma da tela e da exportação).
     *
     * @param {Object} f - `parseFilters`
     * @param {string} dims - níveis por vírgula, na ordem
     * @param {Object} opts - `parsePivotOptions`
     * @returns {Promise<Object|null>} null = mart não publicado
     */
    async getPivotView(f, dims, opts = {}) {
        const levels = resolveLevels(dims);
        const sort = resolveSort(levels, opts.sort, opts.dir);
        const found = await this.getPivotLevel(f, levels, opts.version);
        if (!found) return null;
        const { level } = found;
        const viewKey = `${level.uid}|${sort.by}|${sort.dir}|${opts.q ? normalizeText(opts.q) : ''}`;
        let view = this.views.get(viewKey);
        if (!view) {
            view = buildView(level, { ...sort, q: opts.q || null });
            this.views.set(viewKey, view);
        }
        return { version: found.version, levels, level, view, sort, q: opts.q || null };
    }

    /**
     * Tabela dinâmica do ACPP.
     *
     * - Modo paginado (`opts.paged`): página da visão, com `total` do nível
     *   inteiro, `filtered` (com `q`), `max_sales` e a `version` do retrato.
     * - Modo antigo (sem `page`, D23): a resposta de antes (`rows` até 20 mil
     *   em venda decrescente, `truncated`), mais `total` e `level_rows`. Lê o
     *   mesmo nível materializado: um caminho de SQL só.
     *
     * @param {Object} f - `parseFilters`
     * @param {string} dims - níveis por vírgula, na ordem
     * @param {Object} [opts] - `parsePivotOptions`
     */
    async getPivot(f, dims, opts = {}) {
        if (!opts.paged) {
            const levels = resolveLevels(dims);
            const found = await this.getPivotLevel(f, levels, opts.version || null);
            if (!found) return { version: null };
            const { level } = found;
            const truncated = level.rows.length > MAX_ROWS;
            return {
                version: found.version,
                levels: describeLevels(levels),
                available: describeDimensions(),
                truncated,
                rows: truncated ? level.rows.slice(0, MAX_ROWS) : level.rows,
                total: level.total,
                level_rows: level.rows.length,
            };
        }

        const found = await this.getPivotView(f, dims, opts);
        if (!found) return { version: null };
        const { level, view } = found;
        const page = pageOf(level, view, opts.page || 1, Math.min(opts.pageSize || DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE));
        return {
            version: found.version,
            levels: describeLevels(found.levels),
            available: describeDimensions(),
            sort: { by: found.sort.by, dir: found.sort.dir },
            q: found.q,
            page: page.page,
            page_size: page.page_size,
            pages: page.pages,
            has_more: page.has_more,
            level_rows: level.rows.length,
            row_count: view.count,
            total: level.total,
            filtered: view.filtered,
            max_sales: level.maxSales,
            rows: page.rows,
        };
    }
}

module.exports = { AcppUseCases, margin };
