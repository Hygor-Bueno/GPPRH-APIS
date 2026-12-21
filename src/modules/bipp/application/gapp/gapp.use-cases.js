'use strict';

/**
 * @fileoverview Casos de uso do app GAPP no BIPP (gestão de ativos).
 *
 * Um método por PASTA do app no Qlik. Cada um devolve, numa resposta só, tudo
 * o que a pasta desenha (KPIs, séries dos gráficos e a página da tabela), já
 * com os filtros aplicados — o equivalente às seleções do Qlik.
 *
 * | Método           | Pasta no Qlik            |
 * |------------------|--------------------------|
 * | `getAssets`      | Ativo Fixo               |
 * | `getExpenses`    | Despesas                 |
 * | `getFuel`        | Despesas Combustível     |
 * | `getMaintenance` | Manutenção Detalhada     |
 * | `getFines`       | Multa Detalhada          |
 *
 * As medidas seguem as medidas mestre do app (nomes `m...` nos comentários).
 * Preço por litro = MÉDIA de `total_value / liter_qtd` por abastecimento
 * (`mAvgCostFuel...`), não soma/soma: há `liter_qtd` lançado com a vírgula
 * errada na origem e a soma/soma sai em centavos.
 * "Ano atual" segue `vExpenseYearCurrent = Year(Max(date))`: o maior ano da
 * seleção (o maior ano filtrado, ou o maior ano com dado). "Mesmo período do
 * ano anterior" vai de 1/jan até o dia/mês de HOJE, como
 * `vExpenseFuelDateStart/End...`.
 *
 * ⚠️ Diferença deliberada em relação ao Qlik (decisão de 2026-12-15): no Qlik o
 * seguro entra por LEFT JOIN na FATO_ATIVO e duplica os 54 ativos com mais de
 * um seguro — `count(active_id)` e `sum(value_purchase)` saem inflados lá. No
 * mart o seguro é `gapp.dim_seguro`, à parte, e os totais de ativo são exatos.
 *
 * Respostas em cache pela versão da carga (`generated_at` do manifesto): a
 * carga noturna nova muda a versão e invalida tudo sozinha.
 *
 * @module modules/bipp/application/gapp/gapp.use-cases
 */

const { buildWhere, cacheKey, parseFilters } = require('./gapp-filters');
const { filtered, EXPENSE_TYPE, ITEM_TOTAL, ITEM_UNIT } = require('./gapp-sql');
const { resolveLevels, pivotSelect, describeDimensions, MAX_ROWS } = require('./gapp-pivot');

/** Data até o dia/mês de hoje (comparação "mesmo período" entre anos). */
const UP_TO_TODAY = col => `(month(${col}) < month(current_date)
    OR (month(${col}) = month(current_date) AND day(${col}) <= day(current_date)))`;

const pct = (current, previous) => (previous ? Number((((current - previous) / previous) * 100).toFixed(2)) : null);

class GappUseCases {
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

    /** Consulta sobre a visão filtrada `f`. `extra` vai DEPOIS dos params do WHERE. */
    q(scope, f, body, { extra = [], ...opts } = {}) {
        const where = buildWhere(f, scope, opts);
        return this.query(filtered(scope, where.sql) + body, [...where.params, ...extra]);
    }

    /** Página da tabela + total de linhas. */
    async page(scope, f, columns, orderBy, opts = {}) {
        const offset = (f.page - 1) * f.pageSize;
        const [rows, [{ total }]] = await Promise.all([
            this.q(scope, f, `SELECT ${columns} FROM f ORDER BY ${orderBy} LIMIT ? OFFSET ?`,
                { ...opts, extra: [f.pageSize, offset] }),
            this.q(scope, f, 'SELECT count(*)::INTEGER AS total FROM f', opts),
        ]);
        return { page: f.page, page_size: f.pageSize, total, rows };
    }

    /** Envolve a pasta: versão da carga + cache por (pasta, versão, filtros). */
    async sheet(name, f, build) {
        const manifest = await this.readManifest('gapp');
        if (!manifest) return { version: null };
        const version = manifest.generated_at;
        return this.cache.wrap(`gapp:${name}:${version}:${cacheKey(f)}`, async () => ({
            version,
            ...(await build()),
        }), { scope: 'gapp', version, current: async () => (await this.readManifest('gapp'))?.generated_at ?? null });
    }

    // ─── Opções dos filtros ──────────────────────────────────────────────────

    /** Listas para os filtros da tela (empresa, loja, classe, ano...). */
    async getFilters() {
        const noFilter = { page: 1, pageSize: 1 };
        return this.sheet('filters', noFilter, async () => {
            const [companies, stores, classes, types, drivers, plates, purchaseYears, expenseYears] = await Promise.all([
                this.query('SELECT DISTINCT comp_id AS id, fantasy_name AS name FROM gapp.dim_unidade ORDER BY name'),
                this.query('SELECT unit_id AS id, unit_name AS name, comp_id FROM gapp.dim_unidade ORDER BY name'),
                this.query(`SELECT id_active_class AS id, desc_active_class AS name, desc_active_type AS type
                              FROM gapp.dim_classe_ativo ORDER BY name`),
                this.query(`SELECT DISTINCT exp_type_id_fk::INTEGER AS id, description_type AS name
                              FROM gapp.fato_despesa ORDER BY id`),
                this.query(`SELECT DISTINCT driver_id_fk::INTEGER AS id, driver_username AS name
                              FROM gapp.fato_despesa WHERE driver_id_fk IS NOT NULL AND driver_username IS NOT NULL
                             ORDER BY name`),
                this.query(`SELECT DISTINCT license_plates AS plate FROM gapp.dim_veiculo
                             WHERE license_plates IS NOT NULL ORDER BY plate`),
                this.query('SELECT DISTINCT ano::INTEGER AS year FROM gapp.fato_ativo WHERE ano IS NOT NULL ORDER BY year'),
                this.query('SELECT DISTINCT ano::INTEGER AS year FROM gapp.fato_despesa WHERE ano IS NOT NULL ORDER BY year'),
            ]);
            return {
                companies, stores, classes,
                expense_types: types,
                drivers,
                plates: plates.map(p => p.plate),
                purchase_years: purchaseYears.map(r => r.year),
                expense_years: expenseYears.map(r => r.year),
                status: ['ATIVO', 'INATIVO'],
            };
        });
    }

    // ─── Resumo (fase 1) ─────────────────────────────────────────────────────

    /** KPIs gerais do app, sem filtro (o app aberto sem seleção). */
    async getSummary() {
        const manifest = await this.readManifest('gapp');
        if (!manifest) return { version: null, assets: null, expenses: null };

        const [[assets], [expenses], byType] = await Promise.all([
            this.query(`
                SELECT count(*)::INTEGER                                        AS total,
                       count(*) FILTER (WHERE status_active = 'ATIVO')::INTEGER AS active,
                       coalesce(sum(value_purchase), 0)::DOUBLE                AS purchase_value,
                       round(avg(idade_ativo), 2)::DOUBLE                      AS avg_age_years
                  FROM gapp.fato_ativo`),
            this.query(`
                SELECT count(*)::INTEGER                     AS total,
                       coalesce(sum(total_value), 0)::DOUBLE AS value,
                       coalesce(sum(discount), 0)::DOUBLE    AS discount
                  FROM gapp.fato_despesa`),
            this.query(`
                SELECT exp_type_id_fk::INTEGER               AS type_id,
                       description_type                      AS type,
                       count(*)::INTEGER                     AS total,
                       coalesce(sum(total_value), 0)::DOUBLE AS value
                  FROM gapp.fato_despesa
                 GROUP BY ALL
                 ORDER BY type_id`),
        ]);

        return { version: manifest.generated_at, assets, expenses: { ...expenses, by_type: byType } };
    }

    // ─── Ativo Fixo ──────────────────────────────────────────────────────────

    async getAssets(f) {
        return this.sheet('assets', f, async () => {
            const cy = f.year ? Math.max(...f.year) : null;
            const [[kpis], byClass, byYear, byMonth, byStore, byCompany, byAgeBand, topAssets, [yoy], table] = await Promise.all([
                // mQtdTotalActive, mQtdActive, mValuePurchase, AVG(idade_ativo)
                this.q('asset', f, `
                    SELECT count(*)::INTEGER                                        AS total,
                           count(*) FILTER (WHERE status_active = 'ATIVO')::INTEGER AS active,
                           coalesce(sum(value_purchase), 0)::DOUBLE                AS purchase_value,
                           round(avg(idade_ativo), 2)::DOUBLE                      AS avg_age_years,
                           count(*) FILTER (WHERE idade_ativo >= 10)::INTEGER       AS over_10_years,
                           count(*) FILTER (WHERE flag_nf = 'Sem NF')::INTEGER     AS without_nf
                      FROM f`),
                this.q('asset', f, `
                    SELECT desc_active_class AS class, count(*)::INTEGER AS qty,
                           coalesce(sum(value_purchase), 0)::DOUBLE AS value,
                           round(100 * coalesce(sum(value_purchase), 0) / nullif(sum(sum(value_purchase)) OVER (), 0), 2)::DOUBLE AS pct
                      FROM f GROUP BY ALL ORDER BY value DESC`),
                this.q('asset', f, `
                    SELECT purchase_year::INTEGER AS year, count(*)::INTEGER AS qty,
                           coalesce(sum(value_purchase), 0)::DOUBLE AS value
                      FROM f GROUP BY ALL ORDER BY year`),
                this.q('asset', f, `
                    SELECT purchase_month_start AS month, count(*)::INTEGER AS qty,
                           coalesce(sum(value_purchase), 0)::DOUBLE AS value
                      FROM f GROUP BY ALL ORDER BY month`),
                this.q('asset', f, `
                    SELECT unit_id::INTEGER AS id, unit_name AS store, fantasy_name AS company,
                           count(*)::INTEGER AS qty, coalesce(sum(value_purchase), 0)::DOUBLE AS value
                      FROM f GROUP BY ALL ORDER BY qty DESC`),
                this.q('asset', f, `
                    SELECT comp_id::INTEGER AS id, fantasy_name AS company, count(*)::INTEGER AS qty,
                           round(100 * count(*) / sum(count(*)) OVER (), 2)::DOUBLE AS pct,
                           coalesce(sum(value_purchase), 0)::DOUBLE AS value
                      FROM f GROUP BY ALL ORDER BY qty DESC`),
                this.q('asset', f, `
                    SELECT faixa_idade AS band, count(*)::INTEGER AS qty,
                           coalesce(sum(value_purchase), 0)::DOUBLE AS value
                      FROM f GROUP BY ALL ORDER BY band`),
                this.q('asset', f, `
                    SELECT asset_label AS label, coalesce(sum(value_purchase), 0)::DOUBLE AS value
                      FROM f GROUP BY ALL ORDER BY value DESC, label LIMIT 20`),
                // Texto da pasta: compras do ano atual x mesmo período do ano anterior
                this.q('asset', f, `
                    , y AS (SELECT coalesce(CAST(? AS INTEGER), max(purchase_year))::INTEGER AS cy FROM f)
                    SELECT y.cy AS year,
                           coalesce(sum(value_purchase) FILTER (WHERE purchase_year = y.cy AND ${UP_TO_TODAY('date_purchase')}), 0)::DOUBLE AS value,
                           coalesce(sum(value_purchase) FILTER (WHERE purchase_year = y.cy - 1 AND ${UP_TO_TODAY('date_purchase')}), 0)::DOUBLE AS previous_value
                      FROM f, y GROUP BY y.cy`, { ignorePeriod: true, extra: [cy] }),
                this.page('asset', f, `
                    active_id, brand, model, desc_active_type, desc_active_class, date_purchase,
                    value_purchase::DOUBLE AS value_purchase, status_active, change_date, dep_name,
                    unit_name, nome_utilizador, license_plates, last_revision_date, faixa_idade`,
                'value_purchase DESC NULLS LAST, active_id'),
            ]);

            return {
                kpis,
                same_period: yoy ? { ...yoy, variation_pct: pct(yoy.value, yoy.previous_value) } : null,
                by_class: byClass, by_year: byYear, by_month: byMonth,
                by_store: byStore, by_company: byCompany, by_age_band: byAgeBand,
                top_assets: topAssets,
                table,
            };
        });
    }

    // ─── Despesas ────────────────────────────────────────────────────────────

    async getExpenses(f) {
        return this.sheet('expenses', f, async () => {
            const [[kpis], byType, byMonth, topAssets, byCompany, byDriver, table] = await Promise.all([
                // mQtdExpense, mValueExpense, mValueDiscount + mValueFuel/Maintenance/Fine/Secure
                this.q('expense', f, `
                    SELECT count(DISTINCT expen_id)::INTEGER     AS total,
                           coalesce(sum(total_value), 0)::DOUBLE AS value,
                           coalesce(sum(discount), 0)::DOUBLE    AS discount,
                           coalesce(sum(total_value) FILTER (WHERE exp_type_id_fk = ${EXPENSE_TYPE.FUEL}), 0)::DOUBLE        AS fuel,
                           coalesce(sum(total_value) FILTER (WHERE exp_type_id_fk = ${EXPENSE_TYPE.MAINTENANCE}), 0)::DOUBLE AS maintenance,
                           coalesce(sum(total_value) FILTER (WHERE exp_type_id_fk = ${EXPENSE_TYPE.FINE}), 0)::DOUBLE        AS fines,
                           coalesce(sum(total_value) FILTER (WHERE exp_type_id_fk = ${EXPENSE_TYPE.INSURANCE}), 0)::DOUBLE   AS insurance
                      FROM f`),
                this.q('expense', f, `
                    SELECT exp_type_id_fk::INTEGER AS type_id, description_type AS type,
                           count(*)::INTEGER AS qty, coalesce(sum(total_value), 0)::DOUBLE AS value
                      FROM f GROUP BY ALL ORDER BY value DESC`),
                this.q('expense', f, `
                    SELECT exp_month_start AS month, description_type AS type,
                           coalesce(sum(total_value), 0)::DOUBLE AS value
                      FROM f GROUP BY ALL ORDER BY month, type`),
                // TOP 10 Despesas Ativo (Rank(mValueExpense) <= 10)
                this.q('expense', f, `
                    SELECT asset_label AS label, active_id, coalesce(sum(total_value), 0)::DOUBLE AS value
                      FROM f GROUP BY ALL ORDER BY value DESC, label LIMIT 10`),
                this.q('expense', f, `
                    SELECT comp_id::INTEGER AS id, fantasy_name AS company,
                           coalesce(sum(total_value), 0)::DOUBLE AS value
                      FROM f GROUP BY ALL ORDER BY value DESC`),
                this.q('expense', f, `
                    SELECT driver_username AS driver, coalesce(sum(total_value), 0)::DOUBLE AS value
                      FROM f WHERE driver_username IS NOT NULL
                     GROUP BY ALL ORDER BY value DESC LIMIT 10`),
                this.page('expense', f, `
                    expen_id, exp_date AS date, exp_hour AS hour, description_type AS type, description,
                    number_nf, asset_label, brand, model, desc_active_class, license_plates,
                    description_fuel, provider, username, driver_username,
                    total_value::DOUBLE AS total_value, discount::DOUBLE AS discount`,
                'exp_date DESC, expen_id DESC'),
            ]);
            return { kpis, by_type: byType, by_month: byMonth, top_assets: topAssets, by_company: byCompany, by_driver: byDriver, table };
        });
    }

    // ─── Despesas Combustível ────────────────────────────────────────────────

    async getFuel(f) {
        const fixed = [`exp_type_id_fk = ${EXPENSE_TYPE.FUEL}`];
        return this.sheet('fuel', f, async () => {
            const cy = f.year ? Math.max(...f.year) : null;
            const [[kpis], [ytd], byMonth, byFuelType, byClass100, table] = await Promise.all([
                // mValueFuel, mQtdLiter, mQtdCoupon, mQttKmDriven, mQttKmDrivenPerLiter, mValueFuelLiter
                this.q('expense', f, `
                    SELECT coalesce(sum(total_value), 0)::DOUBLE AS value,
                           coalesce(sum(liter_qtd), 0)::DOUBLE   AS liters,
                           count(coupon_number)::INTEGER         AS coupons,
                           count(DISTINCT driver_username)::INTEGER AS drivers,
                           round(avg(total_value / nullif(liter_qtd, 0)), 2)::DOUBLE AS avg_price_liter,
                           coalesce(sum(km_driven), 0)::DOUBLE   AS km_driven,
                           round(sum(km_driven) / nullif(sum(liter_qtd), 0), 2)::DOUBLE   AS km_per_liter,
                           count(*) FILTER (WHERE flag_km_valido = 0)::INTEGER           AS invalid_km_records
                      FROM f`, { fixed }),
                // mValueFuelYearBackOne, mPercVariationFuel, mVariationQttCoupon, mValueCostEach100Km
                this.q('expense', f, `
                    , y AS (SELECT coalesce(CAST(? AS INTEGER), max(exp_year))::INTEGER AS cy FROM f)
                    SELECT y.cy AS year,
                           coalesce(sum(total_value) FILTER (WHERE exp_year = y.cy AND ${UP_TO_TODAY('exp_date')}), 0)::DOUBLE     AS value,
                           coalesce(sum(total_value) FILTER (WHERE exp_year = y.cy - 1 AND ${UP_TO_TODAY('exp_date')}), 0)::DOUBLE AS previous_value,
                           count(coupon_number) FILTER (WHERE exp_year = y.cy AND ${UP_TO_TODAY('exp_date')})::INTEGER     AS coupons,
                           count(coupon_number) FILTER (WHERE exp_year = y.cy - 1 AND ${UP_TO_TODAY('exp_date')})::INTEGER AS previous_coupons,
                           round(avg(total_value / nullif(liter_qtd, 0)) FILTER (WHERE exp_year = y.cy), 2)::DOUBLE     AS avg_price_liter,
                           round(avg(total_value / nullif(liter_qtd, 0)) FILTER (WHERE exp_year = y.cy - 1), 2)::DOUBLE AS previous_avg_price_liter,
                           round(sum(total_value) FILTER (WHERE exp_year = y.cy)
                                 / nullif(sum(km_driven) FILTER (WHERE exp_year = y.cy), 0) * 100, 2)::DOUBLE        AS cost_per_100km
                      FROM f, y GROUP BY y.cy`, { fixed, ignorePeriod: true, extra: [cy] }),
                this.q('expense', f, `
                    SELECT exp_month_start AS month, coalesce(sum(total_value), 0)::DOUBLE AS value,
                           coalesce(sum(liter_qtd), 0)::DOUBLE AS liters,
                           round(avg(total_value / nullif(liter_qtd, 0)), 2)::DOUBLE AS avg_price_liter
                      FROM f GROUP BY ALL ORDER BY month`, { fixed }),
                this.q('expense', f, `
                    SELECT description_fuel AS fuel, coalesce(sum(total_value), 0)::DOUBLE AS value,
                           coalesce(sum(liter_qtd), 0)::DOUBLE AS liters,
                           round(avg(total_value / nullif(liter_qtd, 0)), 2)::DOUBLE AS avg_price_liter
                      FROM f GROUP BY ALL ORDER BY value DESC`, { fixed }),
                // vClassTop: classe com maior custo por 100 km no ano atual
                this.q('expense', f, `
                    , y AS (SELECT coalesce(CAST(? AS INTEGER), max(exp_year))::INTEGER AS cy FROM f)
                    SELECT desc_active_class AS class,
                           round(sum(total_value) / nullif(sum(km_driven), 0) * 100, 2)::DOUBLE AS cost_per_100km
                      FROM f, y WHERE exp_year = y.cy
                     GROUP BY ALL HAVING sum(km_driven) > 0
                     ORDER BY cost_per_100km DESC`, { fixed, ignorePeriod: true, extra: [cy] }),
                // Pivô por ativo
                this.q('expense', f, `
                    SELECT asset_label AS label, active_id, desc_active_type, desc_active_class, fuel_type,
                           coalesce(sum(total_value), 0)::DOUBLE AS value,
                           coalesce(sum(liter_qtd), 0)::DOUBLE   AS liters,
                           coalesce(sum(km_driven), 0)::DOUBLE   AS km_driven,
                           round(sum(km_driven) / nullif(sum(liter_qtd), 0), 2)::DOUBLE AS km_per_liter,
                           round(sum(total_value) / nullif(sum(km_driven), 0) * 100, 2)::DOUBLE AS cost_per_100km
                      FROM f GROUP BY ALL ORDER BY value DESC LIMIT ? OFFSET ?`,
                { fixed, extra: [f.pageSize, (f.page - 1) * f.pageSize] }),
            ]);
            return {
                kpis,
                same_period: ytd ? {
                    ...ytd,
                    variation_pct: pct(ytd.value, ytd.previous_value),
                    coupons_variation_pct: pct(ytd.coupons, ytd.previous_coupons),
                } : null,
                by_month: byMonth, by_fuel_type: byFuelType,
                cost_per_100km_by_class: byClass100,
                by_asset: { page: f.page, page_size: f.pageSize, rows: table },
            };
        });
    }

    // ─── Manutenção Detalhada ────────────────────────────────────────────────

    async getMaintenance(f) {
        const fixed = [`exp_type_id_fk = ${EXPENSE_TYPE.MAINTENANCE}`];
        const DETAIL = `JOIN gapp.detalhe_manutencao dm ON dm.maint_id = f.maint_id`;
        return this.sheet('maintenance', f, async () => {
            const [[kpis], [parts], byMonth, byCompany, topAssets, table, [{ total }]] = await Promise.all([
                // mValueMaintenance, mAvgCostExpense, count({exp_type=2} distinct active_id)
                this.q('expense', f, `
                    SELECT count(*)::INTEGER                     AS total,
                           count(DISTINCT active_id)::INTEGER    AS assets,
                           coalesce(sum(total_value), 0)::DOUBLE AS value,
                           round(avg(total_value), 2)::DOUBLE    AS avg_value,
                           coalesce(sum(discount), 0)::DOUBLE    AS discount
                      FROM f`, { fixed }),
                // mValueParts, mValueLaborForce, mQtdPartsMaintenance
                this.q('expense', f, `
                    SELECT coalesce(sum(dm."value") FILTER (WHERE dm.is_service = 0), 0)::DOUBLE               AS parts_value,
                           coalesce(sum(dm."value" * dm.quantity) FILTER (WHERE dm.is_service = 1), 0)::DOUBLE AS labor_value,
                           coalesce(sum(dm.quantity) FILTER (WHERE dm.description_part <> 'Mão de obra'), 0)::DOUBLE AS parts_qty
                      FROM f ${DETAIL}`, { fixed }),
                this.q('expense', f, `
                    SELECT exp_month_start AS month, coalesce(sum(total_value), 0)::DOUBLE AS value,
                           count(*)::INTEGER AS qty
                      FROM f GROUP BY ALL ORDER BY month`, { fixed }),
                this.q('expense', f, `
                    SELECT comp_id::INTEGER AS id, fantasy_name AS company,
                           coalesce(sum(total_value), 0)::DOUBLE AS value
                      FROM f GROUP BY ALL ORDER BY value DESC`, { fixed }),
                this.q('expense', f, `
                    SELECT asset_label AS label, active_id, coalesce(sum(total_value), 0)::DOUBLE AS value,
                           count(*)::INTEGER AS qty
                      FROM f GROUP BY ALL ORDER BY value DESC, label LIMIT 15`, { fixed }),
                this.q('expense', f, `
                    SELECT f.expen_id, f.exp_date AS date, f.asset_label, f.technician,
                           dm.description_part, dm.quantity::DOUBLE AS quantity, ${ITEM_UNIT}::DOUBLE AS value,
                           ${ITEM_TOTAL}::DOUBLE AS total, dm.is_service::INTEGER AS is_service
                      FROM f ${DETAIL}
                     ORDER BY f.exp_date DESC, f.expen_id DESC, dm.is_service, dm.description_part
                     LIMIT ? OFFSET ?`, { fixed, extra: [f.pageSize, (f.page - 1) * f.pageSize] }),
                this.q('expense', f, `SELECT count(*)::INTEGER AS total FROM f ${DETAIL}`, { fixed }),
            ]);
            return {
                kpis: { ...kpis, ...parts },
                by_month: byMonth, by_company: byCompany, top_assets: topAssets,
                detail: { page: f.page, page_size: f.pageSize, total, rows: table },
            };
        });
    }

    // ─── Multa Detalhada ─────────────────────────────────────────────────────

    async getFines(f) {
        const fixed = [`exp_type_id_fk = ${EXPENSE_TYPE.FINE}`];
        return this.sheet('fines', f, async () => {
            const [[kpis], byDriver, byGravity, byInfraction, byCompany, byMonth, topAssets, table] = await Promise.all([
                // mQttFine, mValueFine
                this.q('expense', f, `
                    SELECT count(expen_id)::INTEGER              AS total,
                           coalesce(sum(total_value), 0)::DOUBLE AS value,
                           coalesce(sum(discount), 0)::DOUBLE    AS discount,
                           coalesce(sum(points), 0)::INTEGER     AS points,
                           count(DISTINCT driver_username)::INTEGER AS drivers
                      FROM f`, { fixed }),
                // FirstSortedValue(driver_username, -Aggr(Count(DISTINCT fine_id), driver_username)) = o 1º daqui
                this.q('expense', f, `
                    SELECT driver_username AS driver, count(DISTINCT fine_id)::INTEGER AS qty,
                           coalesce(sum(total_value), 0)::DOUBLE AS value, coalesce(sum(points), 0)::INTEGER AS points
                      FROM f WHERE driver_username IS NOT NULL
                     GROUP BY ALL ORDER BY qty DESC, value DESC LIMIT 10`, { fixed }),
                this.q('expense', f, `
                    SELECT gravity, count(*)::INTEGER AS qty, coalesce(sum(total_value), 0)::DOUBLE AS value
                      FROM f GROUP BY ALL ORDER BY qty DESC`, { fixed }),
                this.q('expense', f, `
                    SELECT infraction, count(*)::INTEGER AS qty, coalesce(sum(total_value), 0)::DOUBLE AS value
                      FROM f WHERE infraction IS NOT NULL
                     GROUP BY ALL ORDER BY qty DESC LIMIT 10`, { fixed }),
                this.q('expense', f, `
                    SELECT comp_id::INTEGER AS id, fantasy_name AS company, count(*)::INTEGER AS qty,
                           coalesce(sum(total_value), 0)::DOUBLE AS value
                      FROM f GROUP BY ALL ORDER BY qty DESC`, { fixed }),
                this.q('expense', f, `
                    SELECT exp_month_start AS month, count(*)::INTEGER AS qty,
                           coalesce(sum(total_value), 0)::DOUBLE AS value
                      FROM f GROUP BY ALL ORDER BY month`, { fixed }),
                this.q('expense', f, `
                    SELECT asset_label AS label, active_id, count(*)::INTEGER AS qty,
                           coalesce(sum(total_value), 0)::DOUBLE AS value
                      FROM f GROUP BY ALL ORDER BY qty DESC, value DESC LIMIT 10`, { fixed }),
                this.page('expense', f, `
                    expen_id, fine_id, exp_date AS date, exp_hour AS hour, points, infraction, gravity,
                    description, license_plates, brand, model, desc_active_class, ait, article_ctb,
                    provider, username, driver_username,
                    total_value::DOUBLE AS total_value, discount::DOUBLE AS discount`,
                'exp_date DESC, expen_id DESC', { fixed }),
            ]);
            return {
                kpis: { ...kpis, top_driver: byDriver[0]?.driver ?? null, top_infraction: byInfraction[0]?.infraction ?? null },
                by_driver: byDriver, by_gravity: byGravity, by_infraction: byInfraction,
                by_company: byCompany, by_month: byMonth, top_assets: topAssets,
                table,
            };
        });
    }

    // ─── Tabela dinâmica ─────────────────────────────────────────────────────

    /**
     * Linhas agrupadas pelos níveis escolhidos, no nível mais fundo (a tela
     * monta a árvore). `scope`: 'expense' (despesas) ou 'asset' (ativos).
     * Mesmos filtros das pastas; na visão de ativo, ano/mês são da compra.
     *
     * @param {Object} f - `parseFilters`
     * @param {{ scope: string, dims: string }} pivot
     */
    async getPivot(f, { scope, dims }) {
        const levels = resolveLevels(scope, dims);
        const name = `pivot:${scope}:${levels.map(l => l.id).join('>')}`;
        return this.sheet(name, { ...f, page: 1, pageSize: 1 }, async () => {
            const rows = await this.q(scope, f, pivotSelect(scope, levels));
            const truncated = rows.length > MAX_ROWS;
            return {
                scope,
                levels: levels.map(l => ({ id: l.id, name: l.name, filter: l.filter ?? null })),
                /** Todos os níveis desta visão — o seletor da tela. */
                available: describeDimensions()[scope],
                truncated,
                rows: truncated ? rows.slice(0, MAX_ROWS) : rows,
            };
        });
    }

    /**
     * Peças e serviços de UM lançamento de manutenção (`detalhe_manutencao`)
     * — o nível abaixo de "Lançamento" na tabela dinâmica. Total da linha =
     * a regra do Qlik (`ITEM_TOTAL`). Volta também o valor do lançamento: o
     * detalhe nem sempre fecha com ele na origem, e a tela mostra a diferença.
     * Lançamento que não é manutenção (ou sem detalhe) volta sem linhas.
     *
     * @param {number} expenseId - `expen_id`, inteiro positivo (validado na rota)
     */
    async getExpenseItems(expenseId) {
        const f = parseFilters({});
        return this.sheet(`items:${expenseId}`, f, async () => {
            const rows = await this.q('expense', f, `
                SELECT dm.description_part, dm.quantity::DOUBLE AS quantity, ${ITEM_UNIT}::DOUBLE AS value,
                       ${ITEM_TOTAL}::DOUBLE AS total, dm.is_service::INTEGER AS is_service
                  FROM f JOIN gapp.detalhe_manutencao dm ON dm.maint_id = f.maint_id
                 WHERE f.expen_id = ?
                 ORDER BY dm.is_service, total DESC, dm.description_part`, {
                fixed: [`exp_type_id_fk = ${EXPENSE_TYPE.MAINTENANCE}`],
                extra: [expenseId],
            });
            const [head] = await this.q('expense', f,
                'SELECT total_value::DOUBLE AS value, coalesce(discount, 0)::DOUBLE AS discount FROM f WHERE expen_id = ?',
                { extra: [expenseId] });
            return { expense_id: expenseId, expense_value: head?.value ?? null, discount: head?.discount ?? 0, rows };
        });
    }

    /** Níveis que cada visão oferece (para a tela montar o seletor). */
    pivotDimensions() {
        return describeDimensions();
    }
}

module.exports = { GappUseCases };
