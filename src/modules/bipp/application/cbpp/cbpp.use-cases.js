'use strict';

/**
 * @fileoverview Casos de uso do app CBPP: apuração da CBS com o que está na
 * Consinco e no Protheus (entradas, saídas e alíquotas), lida do mart `cbpp`. O ETL já
 * entrega os dois no mesmo formato; `origin` diz de qual sistema é cada linha.
 *
 * O app aponta inconsistências para Fiscal, Comercial e gerência; não corrige
 * nada. As notas que a Receita apurou vêm no mesmo mart e entram como apontamentos
 * `rfb_*` e no bloco `rfb` do resumo; antes da primeira consulta à Receita, ficam vazias.
 *
 * Datas: emissão na entrada, movimento na saída. Respostas em cache pela versão
 * da carga (`generated_at` do manifesto).
 *
 * @module modules/bipp/application/cbpp/cbpp.use-cases
 */

const { buildWhere } = require('./cbpp-filters');
const { ISSUE_RULES, ISSUE_CODES, wrongRates, isActive, projectRate, expectedCbsSql, TRANSFER_CGOS } = require('../../domain/cbpp-issues.rules');

const DATASET = 'cbpp';
const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 200;
/** Semanas da evolução, contando a da última data da carga. */
const TREND_WEEKS = 13;

/** Identidade da nota: a chave pode faltar em nota antiga ou de serviço. */
const NOTE = "CASE WHEN invoice IS NOT NULL THEN concat_ws('|', store_id, supplier_id, invoice, series) END";

/** Agrupamentos do detalhe (lista branca): chave e rótulo de cada linha. */
const GROUPS = Object.freeze({
    store: { key: 'store_id', label: 'store_name' },
    supplier: { key: 'supplier_id', label: 'supplier_name' },
    product: { key: 'product_id', label: 'product_name' },
});

/** Campos em que a busca do detalhe procura. */
const searchSql = productCode => `strip_accents(lower(concat_ws(' ', supplier_name, product_name, ncm, invoice, access_key, store_name, ${productCode})))`;

/** Sem consulta nova por tantas horas (até a carga), a parte da Receita está desatualizada. */
const STALE_HOURS = 48;

const normalize = text => String(text).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

const DAY = 86400000;
const isoDay = ms => new Date(ms).toISOString().slice(0, 10);

/** Segundas-feiras das últimas semanas até `lastDate`, da mais antiga à mais nova. */
function trendWeeks(lastDate) {
    const last = Date.parse(lastDate);
    const monday = last - ((new Date(last).getUTCDay() + 6) % 7) * DAY;
    return Array.from({ length: TREND_WEEKS }, (_, i) => isoDay(monday - (TREND_WEEKS - 1 - i) * 7 * DAY));
}

/** Transferência entre lojas: repete na lista a mercadoria que já apareceu na compra. */
const TRANSFER = `source = 'entry' AND cgo IN (${TRANSFER_CGOS.join(', ')})`;

/** As partes da conta, para a tela mostrar passo a passo. `full_cbs` = base × alíquota, antes da redução. */
const accountSql = (expected, { expectedBase }) => `sum(${expectedBase}) AS expected_base, sum(item_value) AS item_value, sum(base * rate / 100) AS full_cbs, sum(${expected}) AS expected_cbs,
                   min(rate) AS rate_min, max(rate) AS rate_max, min(reduction) AS reduction_min, max(reduction) AS reduction_max`;

class CbppUseCases {
    /**
     * @param {Object} deps
     * @param {(sql: string, params?: any[]) => Promise<Object[]>} deps.query
     * @param {(dataset: string) => Promise<Object|null>} deps.readManifest
     * @param {{ wrap: Function }} [deps.cache]
     */
    constructor({ query, readManifest, cache }) {
        this.query = query;
        this.readManifest = readManifest;
        this.cache = cache || { wrap: (key, fn) => fn() };
    }

    /** Versão da carga + cache por (nome, versão, filtros), como no ACPP. */
    async cached(name, key, build) {
        const manifest = await this.readManifest(DATASET);
        if (!manifest) return { version: null };
        const version = manifest.generated_at;
        return this.cache.wrap(`${DATASET}:${name}:${version}:${key}`,
            async () => ({ version, ...(await build()) }),
            { scope: DATASET, version, current: async () => (await this.readManifest(DATASET))?.generated_at ?? null });
    }

    /** O mart publicado já tem as tabelas da Receita? (schema 1.1 em diante) */
    async hasRfb() {
        return Boolean((await this.readManifest(DATASET))?.columns?.dim_rfb_status);
    }

    /** O mart separa Consinco e Protheus? (schema 1.3 em diante; antes, tudo é Consinco) */
    async hasOrigin() {
        const columns = (await this.readManifest(DATASET))?.columns?.fact_sales ?? [];
        return columns.some(c => c.name === 'origin');
    }

    /** Filtros que o mart publicado entende: sem a coluna, a escolha de sistema é ignorada. */
    async usable(f) {
        return f.origin && !await this.hasOrigin() ? { ...f, origin: null } : f;
    }

    /** Base refeita e cClassTrib existem do schema 1.2 em diante; antes disso, a coluna sai nula. */
    async optionalColumns() {
        const columns = (await this.readManifest(DATASET))?.columns?.fact_issues ?? [];
        const names = new Set(columns.map(c => c.name));
        const pick = (name, type) => (names.has(name) ? name : `NULL::${type}`);
        return {
            expectedBase: pick('expected_base', 'DOUBLE'),
            code: pick('cclasstrib', 'VARCHAR'),
            supplierCode: pick('supplier_cclasstrib', 'VARCHAR'),
            simples: pick('supplier_simples', 'BOOLEAN'),
            origin: pick('origin', 'VARCHAR'),
            supplierNumber: pick('supplier_code', 'VARCHAR'),
            productNumber: pick('product_code', 'VARCHAR'),
            taxRules: pick('rules', 'VARCHAR'),
        };
    }

    /** Lojas, fornecedores e o intervalo de datas do mart. */
    async getFilters() {
        return this.cached('filters', '', async () => {
            const hasOrigin = await this.hasOrigin();
            const [stores, suppliers, [range], origins] = await Promise.all([
                this.query(`SELECT store_id AS id, store_name AS name${hasOrigin ? ', origin' : ''} FROM cbpp.dim_store ORDER BY id`),
                this.query(`SELECT supplier_id AS id, any_value(supplier_name) AS name${hasOrigin ? ', any_value(origin) AS origin' : ''}
                              FROM cbpp.fact_entries WHERE NOT is_own GROUP BY supplier_id ORDER BY name`),
                this.query(`SELECT strftime(max(sale_date), '%Y-%m-%d') AS last_date,
                                   strftime(min(sale_date), '%Y-%m-%d') AS first_sale_date
                              FROM cbpp.fact_sales`),
                /* Até quando vão os dados de cada sistema: um pode falhar numa carga e o outro não. */
                hasOrigin ? this.query(`SELECT origin AS id, strftime(max(sale_date), '%Y-%m-%d') AS last_date
                                          FROM cbpp.fact_sales GROUP BY origin ORDER BY origin`) : [],
            ]);
            return {
                stores, suppliers, origins,
                first_date: '2026-01-01', // início da CBS nas notas; emissão anterior é nota lançada com atraso
                first_sale_date: range?.first_sale_date ?? null,
                last_date: range?.last_date ?? null,
            };
        });
    }

    /**
     * Números do topo, apontamentos do recorte e alíquotas cadastradas erradas.
     * A evolução semanal e a última ocorrência seguem loja e fornecedor, mas não o
     * período: servem para dizer se o caso continua ou parou.
     */
    async getSummary(asked) {
        const f = await this.usable(asked);
        return this.cached('summary', JSON.stringify(f), async () => {
            const expected = expectedCbsSql(await this.hasRfb());
            const hasOrigin = await this.hasOrigin();
            const entries = buildWhere(f);
            const sales = buildWhere(f, { dateColumn: 'sale_date', supplier: false });
            const [range] = await this.query("SELECT strftime(max(sale_date), '%Y-%m-%d') AS last_date FROM cbpp.fact_sales");
            const lastDate = range?.last_date ?? null;
            const weeks = lastDate ? trendWeeks(lastDate) : [];
            const always = buildWhere({ ...f, dateFrom: null, dateTo: null });
            const recent = buildWhere({ ...f, dateFrom: weeks[0] ?? null, dateTo: lastDate });
            const [[purchase], [sale], issues, rates, seen, weekly] = await Promise.all([
                this.query(`SELECT count(*) AS notes, coalesce(sum(base), 0) AS base, coalesce(sum(cbs), 0) AS cbs
                              FROM cbpp.fact_entries WHERE ${['NOT is_own', ...entries.conds].join(' AND ')}`, entries.params),
                this.query(`SELECT coalesce(sum(items), 0)::BIGINT AS items, coalesce(sum(base), 0) AS base,
                                   coalesce(sum(cbs), 0) AS cbs${hasOrigin ? `,
                                   coalesce(sum(cbs) FILTER (WHERE origin = 'consinco'), 0) AS consinco_cbs,
                                   coalesce(sum(cbs) FILTER (WHERE origin = 'protheus'), 0) AS protheus_cbs` : ''}
                              FROM cbpp.fact_sales ${sales.sql}`, sales.params),
                this.query(`SELECT rule, source, sum(items)::BIGINT AS items, count(DISTINCT ${NOTE}) AS notes,
                                   count(DISTINCT store_id) AS stores, count(DISTINCT product_id) AS products,
                                   sum(base) AS base, sum(cbs) AS cbs, sum(${expected}) AS expected_cbs, sum(impact) AS impact,
                                   strftime(min(ref_date), '%Y-%m-%d') AS first_date,
                                   strftime(max(ref_date), '%Y-%m-%d') AS last_date
                              FROM cbpp.fact_issues ${entries.sql}
                             GROUP BY rule, source`, entries.params),
                this.query(`SELECT rate_id, rate, expected_rate, strftime(valid_from, '%Y-%m-%d') AS valid_from,
                                   strftime(valid_to, '%Y-%m-%d') AS valid_to${hasOrigin ? ', origin, branches' : ''}
                              FROM cbpp.dim_rate ORDER BY valid_from${hasOrigin ? ', origin' : ''}`),
                this.query(`SELECT rule, source, strftime(max(ref_date), '%Y-%m-%d') AS last_seen
                              FROM cbpp.fact_issues ${always.sql} GROUP BY rule, source`, always.params),
                this.query(`SELECT rule, source, strftime(date_trunc('week', ref_date), '%Y-%m-%d') AS week,
                                   sum(items)::BIGINT AS items, sum(base) AS base, sum(impact) AS impact
                              FROM cbpp.fact_issues ${recent.sql} GROUP BY rule, source, week`, recent.params),
            ]);
            const rfb = await this.getRfb(f);
            const same = (a, b) => a.rule === b.rule && a.source === b.source;
            const story = (row) => {
                const lastSeen = seen.find(s => same(s, row))?.last_seen ?? row.last_date;
                /* A Receita só é conferida até `settled_until`: é ali que "parou" se mede. */
                const reference = row.rule.startsWith('rfb_') ? rfb?.settled_until ?? lastDate : lastDate;
                const points = weekly.filter(w => same(w, row));
                return {
                    last_seen: lastSeen,
                    active: !reference || isActive(lastSeen, reference),
                    trend: weeks.map((week) => {
                        const point = points.find(p => p.week === week);
                        return { week, items: point?.items ?? 0, base: point?.base ?? 0, impact: point?.impact ?? 0 };
                    }),
                };
            };
            return {
                last_date: lastDate,
                purchase,
                /* Com fornecedor escolhido, as saídas não fazem parte do recorte. */
                sale: f.supplier ? null : sale,
                rfb,
                issues: ISSUE_CODES.flatMap(code => ['entry', 'sale']
                    .map(source => issues.find(i => i.rule === code && i.source === source))
                    .filter(Boolean)
                    .map(row => ({ ...ISSUE_RULES[code], ...row, ...story(row) }))),
                /* Cada sistema tem a sua alíquota: a simulação usa só as saídas dele. */
                wrong_rates: wrongRates(rates).filter(rate => !f.origin || rate.origin === f.origin).map(rate => ({
                    ...rate,
                    projection: f.supplier ? null : projectRate(rate.origin ? sale?.[`${rate.origin}_cbs`] : sale?.cbs,
                        f.dateTo ?? lastDate, rate, rates.filter(r => r.origin === rate.origin)),
                })),
            };
        });
    }

    /**
     * O que a Receita apurou no recorte, ao lado da Consinco. null = nenhuma consulta ainda.
     * As saídas só se comparam nos dias que a Receita já fechou (`covered_from` a `settled_until`)
     * e nas lojas da raiz de CNPJ da credencial.
     */
    async getRfb(f) {
        if (!await this.hasRfb()) return null;
        const status = await this.query(`SELECT api, environment, strftime(covered_from, '%Y-%m-%d') AS covered_from,
                                                strftime(settled_until, '%Y-%m-%d') AS settled_until,
                                                strftime(last_capture, '%Y-%m-%dT%H:%M:%SZ') AS last_capture
                                           FROM cbpp.dim_rfb_status`);
        const credits = status?.find(s => s.api === 'creditos');
        if (!credits) return null;
        const debits = status.find(s => s.api === 'debitos');
        const where = buildWhere(f);
        const notes = await this.query(`SELECT status, count(*)::BIGINT AS notes, coalesce(sum(cbs), 0) AS cbs,
                                               coalesce(sum(rfb_cbs), 0) AS rfb_cbs
                                          FROM cbpp.fact_rfb_notes ${where.sql} GROUP BY status ORDER BY status`, where.params);
        const manifest = await this.readManifest(DATASET);
        const { api, ...rest } = credits;
        return {
            ...rest,
            stale: Date.parse(manifest?.generated_at) - Date.parse(credits.last_capture) > STALE_HOURS * 3600000,
            notes,
            sale: debits && !f.supplier ? await this.getRfbSales(f, debits) : null,
        };
    }

    async getRfbSales(f, { covered_from: covered, settled_until: settled }) {
        const from = f.dateFrom && f.dateFrom > covered ? f.dateFrom : covered;
        const to = f.dateTo && f.dateTo < settled ? f.dateTo : settled;
        if (from > to) return null;
        const where = buildWhere({ ...f, dateFrom: from, dateTo: to }, { dateColumn: 'sale_date', supplier: false });
        const inRfb = 'store_id IN (SELECT store_id FROM cbpp.dim_store WHERE in_rfb)';
        const [[ours], [theirs]] = await Promise.all([
            this.query(`SELECT coalesce(sum(cbs), 0) AS cbs FROM cbpp.fact_sales ${where.sql} AND ${inRfb}`, where.params),
            this.query(`SELECT coalesce(sum(cbs), 0) AS cbs, coalesce(sum(documents), 0)::BIGINT AS documents
                          FROM cbpp.fact_rfb_sales ${where.sql}`, where.params),
        ]);
        return { from, to, cbs: ours.cbs, rfb_cbs: theirs.cbs, documents: theirs.documents };
    }

    /**
     * Detalhe de um apontamento, por página: item a item ou agrupado por loja,
     * fornecedor ou produto. Maior valor envolvido primeiro.
     *
     * @param {Object} f - saída de `parseFilters`
     * @param {{ rule: string, source: string, group?: string, q?: string, page?: string, page_size?: string }} options
     */
    async getIssues(asked, options) {
        const f = await this.usable(asked);
        const { rule, source } = options;
        const group = options.group && options.group !== 'item' ? options.group : null;
        const page = Number(options.page) || 1;
        const pageSize = Math.min(Number(options.page_size) || DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE);
        const search = options.q ? normalize(options.q) : '';

        return this.cached('issues', JSON.stringify([f, rule, source, group, page, pageSize, search]), async () => {
            const hasRfb = await this.hasRfb();
            const rfbCbs = hasRfb ? 'rfb_cbs' : 'NULL::DOUBLE';
            const expected = expectedCbsSql(hasRfb);
            const optional = await this.optionalColumns();
            const { expectedBase, code, supplierCode, simples, origin, supplierNumber, productNumber, taxRules } = optional;
            const where = buildWhere(f);
            const conds = ['rule = ?', 'source = ?', ...where.conds];
            const params = [rule, source, ...where.params];
            if (search) { conds.push(`contains(${searchSql(productNumber)}, ?)`); params.push(search); }
            const filtered = `WITH f AS (SELECT * FROM cbpp.fact_issues WHERE ${conds.join(' AND ')})`;

            const body = group ? this.groupSql(GROUPS[group], rfbCbs, accountSql(expected, optional), optional) : `
                SELECT strftime(ref_date, '%Y-%m-%d') AS ref_date, store_id, store_name, supplier_id, supplier_name,
                       invoice, series, access_key, cgo, cgo_name, item, product_id, product_name, ncm,
                       scenario_id, scenario_name, items, item_value, base, rate, reduction, cbs, ${rfbCbs} AS rfb_cbs, impact,
                       base * rate / 100 AS full_cbs, ${expected} AS expected_cbs, ${expectedBase} AS expected_base,
                       ${code} AS cclasstrib, ${supplierCode} AS supplier_cclasstrib, ${simples} AS supplier_simples,
                       ${origin} AS origin, ${supplierNumber} AS supplier_code, ${productNumber} AS product_code, ${taxRules} AS rules
                  FROM f
                 ORDER BY abs(impact) DESC NULLS LAST, base DESC, item_value DESC NULLS LAST, ref_date DESC, store_id, invoice, item, product_id`;

            const [rows, [total], codes] = await Promise.all([
                this.query(`${filtered} ${body} LIMIT ? OFFSET ?`, [...params, pageSize + 1, (page - 1) * pageSize]),
                this.query(`${filtered} SELECT ${group ? `count(DISTINCT ${GROUPS[group].key})` : 'count(*)'} AS rows, coalesce(sum(items), 0)::BIGINT AS items,
                                   count(DISTINCT ${NOTE}) AS notes, coalesce(sum(base), 0) AS base,
                                   coalesce(sum(cbs), 0) AS cbs, sum(${rfbCbs}) AS rfb_cbs, sum(impact) AS impact,
                                   count(*) FILTER (WHERE ${TRANSFER}) AS transfer_items,
                                   coalesce(sum(impact) FILTER (WHERE ${TRANSFER}), 0) AS transfer_impact,
                                   ${accountSql(expected, optional)} FROM f`, params),
                /* O que a Consinco usou × o que o fornecedor declarou. O Protheus não tem o XML do fornecedor aqui. */
                this.query(`${filtered} SELECT ${code} AS cclasstrib, ${supplierCode} AS supplier_cclasstrib, sum(items)::BIGINT AS items,
                                   count(*) FILTER (WHERE ${simples}) AS simples_items, sum(impact) AS impact
                              FROM f WHERE source = 'entry' AND ${origin} IS DISTINCT FROM 'protheus' AND NOT (${TRANSFER})
                             GROUP BY 1, 2 ORDER BY items DESC, 1, 2`, params),
            ]);
            return {
                ...ISSUE_RULES[rule], rule, source, group: group || 'item', page, page_size: pageSize,
                rows: rows.slice(0, pageSize), has_more: rows.length > pageSize, total,
                codes: code === 'cclasstrib' && !ISSUE_RULES[rule]?.per_note ? codes : null,
            };
        });
    }

    groupSql({ key, label }, rfbCbs, account, { code, supplierCode, origin }) {
        return `
            SELECT ${key} AS id, any_value(${label}) AS name, any_value(${origin}) AS origin, any_value(ncm) AS ncm,
                   string_agg(DISTINCT ${code}, ', ' ORDER BY ${code}) AS cclasstrib,
                   string_agg(DISTINCT ${supplierCode}, ', ' ORDER BY ${supplierCode}) AS supplier_cclasstrib, sum(items)::BIGINT AS items,
                   count(DISTINCT ${NOTE}) AS notes, sum(base) AS base, sum(cbs) AS cbs, sum(${rfbCbs}) AS rfb_cbs, sum(impact) AS impact,
                   ${account}
              FROM f GROUP BY ${key}
             ORDER BY abs(sum(impact)) DESC NULLS LAST, sum(base) DESC, sum(item_value) DESC NULLS LAST, id`;
    }
}

module.exports = { CbppUseCases, GROUPS, trendWeeks };
