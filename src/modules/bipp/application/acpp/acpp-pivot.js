'use strict';

/**
 * @fileoverview Tabela dinâmica do ACPP — níveis numa LISTA BRANCA.
 *
 * A tela escolhe os níveis pelo nome (`dims=cat1,cat2,product`); a expressão
 * SQL de cada um mora aqui e nunca vem do cliente. As medidas são todas somas;
 * margem (lucro ÷ venda) e "% do nível" são calculados sobre as somas — margem
 * não se soma.
 *
 * Mesmas dimensões do `group_by` da rota `/acpp/profitability`, com os
 * mesmos rótulos (categoria nível 2 = "DEPARTAMENTO > CATEGORIA").
 *
 * ─── Pivô paginado (D17-C, 2026-12-18, `docs/apps/ACPP/02-desenho.md`) ────────
 * - O nível é MATERIALIZADO uma vez por (recorte, versão da carga), com o total
 *   no mesmo `GROUP BY` (`GROUPING SETS (..., ())`): mesma expressão `MEASURES`
 *   e mesmo `f` dos KPIs, então rodapé = KPIs por construção.
 * - Acima de `BIPP_PIVOT_MAX_ROWS` linhas → 422 `BIPP_PIVOT_TOO_LARGE`; a lista
 *   nunca sai cortada (D18).
 * - Ordenação, filtro de rótulo e páginas saem da memória, sem SQL: `sort` é a
 *   chave de uma tabela fixa de comparadores (`SORTS`) e `q` é comparado em JS
 *   ("contém", sem acento e sem maiúscula, D20).
 * - Desempate fixo em toda ordenação (chaves e rótulos, por código de
 *   caractere): páginas sem buraco e sem repetição. Margem nula (venda < R$ 1)
 *   vai sempre para o fim, nas duas direções.
 * - Texto (`label`, `key`) ordena como `Intl.Collator('pt-BR', base, numeric)`:
 *   "10 - X" depois de "9 - X". O ranking é calculado uma vez por nível e fica
 *   guardado nele; a comparação usa uma chave que imita o collator (ver
 *   `collationKey`), porque o collator puro parava o event loop ~1,3 s.
 *
 * @module modules/bipp/application/acpp/acpp-pivot
 */

const { AppError } = require('../../../../errors/app.error');
const { BadRequestError } = require('../../../../errors/bad-request.error');

const MAX_LEVELS = 6;
/** Modo antigo (sem `page`): corte das linhas na resposta, como antes (D23). Sai junto com o modo antigo. */
const MAX_ROWS = 20_000;
/**
 * Teto padrão de linhas de um nível (D18); o valor em uso vem de
 * `BIPP_PIVOT_MAX_ROWS`. 50 mil (achado P3 do `09-performance.md`: ~500 B por
 * linha medidos; o maior nível isolado, Produto em 9 anos, tem ~31 mil).
 */
const DEFAULT_PIVOT_MAX_ROWS = 50_000;
const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 200;
/** Rótulo vazio: o mesmo texto que a tela mostra. É nele que o `q` procura. */
const NO_LABEL = 'Não informado';
/** Níveis de tempo: ordem padrão cronológica (`key asc`). */
const TIME_LEVELS = new Set(['year', 'month', 'day']);
/** Medidas somáveis, na ordem da resposta. */
const MEASURE_FIELDS = Object.freeze(['qty', 'sales', 'net_cost', 'taxes', 'profit', 'promo_sales', 'expense']);

const CHANNEL_LABEL = `CASE channel WHEN 'pdv' THEN 'Loja física (PDV)' WHEN 'b2b' THEN 'Venda NF-e (B2B)'
    WHEN 'ifood' THEN 'iFood' WHEN 'ecommerce' THEN 'E-commerce' ELSE 'Outros' END`;

/**
 * `group` = colunas CRUAS de agrupamento, `[expressão, apelido]` (achado P1:
 * `CAST`/`concat` antes do `GROUP BY` rodavam em ~82 milhões de linhas; cru é
 * 25–43% mais rápido). `key` = o que identifica a linha (e alimenta o filtro
 * `filter`, se houver) e `label` = o texto, ambos montados DEPOIS do
 * `GROUP BY`, sobre os apelidos de `group`.
 */
const DIMENSIONS = Object.freeze({
    channel:  { name: 'Canal', group: [['channel', 'channel']], key: 'channel', label: CHANNEL_LABEL, filter: 'channel' },
    store:    { name: 'Loja', group: [['store_id', 'store_id'], ['store_name', 'store_name']],
                key: 'store_id', label: 'store_name', filter: 'store' },
    cat1:     { name: 'Departamento', group: [['cat1_id', 'cat1_id'], ['cat1_name', 'cat1_name']],
                key: 'cat1_id', label: 'cat1_name', filter: 'cat1' },
    cat2:     { name: 'Categoria', group: [['cat2_id', 'cat2_id'], ['cat1_name', 'cat1_name'], ['cat2_name', 'cat2_name']],
                key: 'cat2_id', label: "concat_ws(' > ', cat1_name, cat2_name)", filter: 'cat2' },
    cat3:     { name: 'Subcategoria',
                group: [['cat3_id', 'cat3_id'], ['cat1_name', 'cat1_name'], ['cat2_name', 'cat2_name'], ['cat3_name', 'cat3_name']],
                key: 'cat3_id', label: "concat_ws(' > ', cat1_name, cat2_name, cat3_name)", filter: 'cat3' },
    buyer:    { name: 'Comprador', group: [['buyer_id', 'buyer_id'], ['buyer_name', 'buyer_name']],
                key: 'buyer_id', label: 'buyer_name', filter: 'buyer' },
    supplier: { name: 'Fornecedor', group: [['supplier_id', 'supplier_id'], ['supplier_name', 'supplier_name']],
                key: 'supplier_id', label: 'supplier_name', filter: 'supplier' },
    product:  { name: 'Produto', group: [['product_id', 'product_id'], ['product_name', 'product_name']],
                key: 'product_id', label: "concat(product_id, ' - ', product_name)", filter: 'product' },
    promo:    { name: 'Promoção', group: [['is_promo', 'is_promo']], key: "CASE WHEN is_promo THEN 'S' ELSE 'N' END",
                label: "CASE WHEN is_promo THEN 'Em promoção' ELSE 'Sem promoção' END", filter: 'promo' },
    year:     { name: 'Ano', group: [['"year"', '"year"']], key: '"year"', label: '"year"', filter: 'year' },
    // Mês pela própria data (não pelas colunas "year"/"month" do mart): o mesmo resultado de antes, sem supor nada.
    month:    { name: 'Mês', group: [["date_trunc('month', sale_date)", 'sale_month']],
                key: "strftime(sale_month, '%Y-%m')", label: "strftime(sale_month, '%m/%Y')" },
    day:      { name: 'Dia', group: [['sale_date', 'sale_date']],
                key: "strftime(sale_date, '%Y-%m-%d')", label: "strftime(sale_date, '%d/%m/%Y')" },
});

/** Medidas — todas somáveis para cima. */
const MEASURES = `
    coalesce(sum(qty), 0)::DOUBLE         AS qty,
    coalesce(sum(sales), 0)::DOUBLE       AS sales,
    coalesce(sum(net_cost), 0)::DOUBLE    AS net_cost,
    coalesce(sum(taxes), 0)::DOUBLE       AS taxes,
    coalesce(sum(profit), 0)::DOUBLE      AS profit,
    coalesce(sum(promo_sales), 0)::DOUBLE AS promo_sales,
    coalesce(sum(expense), 0)::DOUBLE     AS expense`;

/**
 * LISTA BRANCA da ordenação: `sort` só escolhe uma destas entradas, nunca vira
 * SQL. `text` = ordena pelos rótulos (`l`) ou chaves (`k`) de todos os níveis;
 * `field` = medida numérica. `share` é apelido de `sales` (mesma ordem).
 */
const SORTS = Object.freeze({
    label:       { text: 'l', name: 'Rótulo' },
    key:         { text: 'k', name: 'Código' },
    sales:       { field: 'sales', name: 'Venda' },
    share:       { field: 'sales', name: '% do nível' },
    profit:      { field: 'profit', name: 'Lucratividade' },
    margin:      { field: 'margin_pct', name: 'Margem' },
    qty:         { field: 'qty', name: 'Quantidade' },
    net_cost:    { field: 'net_cost', name: 'Custo líquido' },
    taxes:       { field: 'taxes', name: 'Impostos' },
    promo_sales: { field: 'promo_sales', name: 'Venda em promoção' },
});
const SORT_KEYS = Object.freeze(Object.keys(SORTS));

const collator = new Intl.Collator('pt-BR', { sensitivity: 'base', numeric: true });

/** Margem em % (lucro ÷ venda); venda simbólica (< R$ 1) não tem margem, como no ACPP. */
const margin = (profit, sales) => (Math.abs(sales) >= 1 ? Number(((profit / sales) * 100).toFixed(2)) : null);
/** Parte do todo em %, 2 casas; todo zero → null. */
const pct = (part, whole) => (whole ? Number(((part / whole) * 100).toFixed(2)) : null);
/** Tira o ruído de soma de ponto flutuante (0,1 + 0,2) sem perder casas reais. */
const clean = n => Math.round(n * 1e6) / 1e6;

/** Texto que a tela mostra para o rótulo. */
const displayLabel = v => (v === null || v === undefined || v === '' ? NO_LABEL : String(v));
/** "Contém" sem acento e sem maiúscula (D20). */
const normalizeText = s => String(s).normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

/** Lista da tela → definições, conferindo a lista branca. */
function resolveLevels(dims) {
    const keys = String(dims || '').split(',').map(s => s.trim()).filter(Boolean);
    if (!keys.length || keys.length > MAX_LEVELS) {
        throw new AppError(`Escolha de 1 a ${MAX_LEVELS} níveis.`, 400, { code: 'BIPP_PIVOT_LEVELS' });
    }
    if (new Set(keys).size !== keys.length) {
        throw new AppError('Nível repetido.', 400, { code: 'BIPP_PIVOT_LEVELS' });
    }
    return keys.map((key) => {
        const def = DIMENSIONS[key];
        if (!def) throw new AppError(`Nível desconhecido: ${key}.`, 400, { code: 'BIPP_PIVOT_LEVELS' });
        return { id: key, ...def };
    });
}

/**
 * SQL do nível materializado, sobre a visão `f`, em duas etapas:
 * 1. `g` (subconsulta): agrupa pelas colunas CRUAS dos níveis, com a linha de total
 *    (`is_total` = 1) no mesmo `GROUP BY GROUPING SETS (..., ())` — mesma
 *    expressão `MEASURES` e mesmo `f` dos KPIs (achado P1);
 * 2. monta chave e rótulo (k0, l0, k1, l1...) só nas linhas já agrupadas e
 *    reagrupa por eles (`GROUP BY ALL`). Isso mantém exatamente o agrupamento
 *    de antes (chave + rótulo), mesmo que duas combinações cruas deem o mesmo
 *    texto, e custa nada (milhares de linhas, não milhões).
 * `LIMIT teto + 2` NO SQL (+1 do total, +1 para saber se passou do teto):
 * nunca aplicar o teto só em JS (achado P5, risco de OOM).
 *
 * @param {Array} levels - saída de `resolveLevels`
 * @param {number} maxRows - teto (configuração, nunca do usuário)
 */
function levelSelect(levels, maxRows) {
    const raw = [];
    const seen = new Set();
    for (const lv of levels) {
        for (const [expr, alias] of lv.group) {
            if (seen.has(alias)) continue;
            seen.add(alias);
            raw.push({ expr, alias });
        }
    }
    const rawCols = raw.map(c => (c.expr === c.alias ? c.expr : `${c.expr} AS ${c.alias}`));
    const cols = levels.map((lv, i) => `CAST(${lv.key} AS VARCHAR) AS k${i}, CAST(${lv.label} AS VARCHAR) AS l${i}`);
    const limit = Math.trunc(Number(maxRows)) + 2;
    // Subconsulta (não CTE): quem chama já prefixa `WITH f AS (...)`.
    return `SELECT ${cols.join(', ')}, ${MEASURES}, is_total
              FROM (SELECT ${rawCols.join(', ')}, ${MEASURES},
                           grouping(${raw[0].expr})::INTEGER AS is_total
                      FROM f
                     GROUP BY GROUPING SETS ((${raw.map(c => c.expr).join(', ')}), ())) AS g
             GROUP BY ALL
             ORDER BY is_total DESC, sales DESC
             LIMIT ${limit}`;
}

/** Catálogo para a tela: os níveis que o ACPP oferece. */
function describeDimensions() {
    return Object.entries(DIMENSIONS).map(([id, d]) => ({ id, name: d.name, filter: d.filter ?? null }));
}

/** Níveis escolhidos, no formato da resposta. */
function describeLevels(levels) {
    return levels.map(l => ({ id: l.id, name: l.name, filter: l.filter ?? null }));
}

/** 422: o nível passou do teto. A lista nunca sai cortada (D18). */
function tooLargeError(maxRows) {
    const amount = maxRows % 1000 === 0 ? `${maxRows / 1000} mil` : maxRows.toLocaleString('pt-BR');
    return new AppError(
        `Este nível tem mais de ${amount} linhas. Abra um nível acima ou use filtros.`,
        422,
        { code: 'BIPP_PIVOT_TOO_LARGE' },
    );
}

/** 409: a versão pedida não está mais disponível; a tela recomeça. */
function versionChangedError() {
    return new AppError(
        'Chegou uma carga nova; a tela foi atualizada.',
        409,
        { code: 'BIPP_VERSION_CHANGED' },
    );
}

/** Medidas zeradas + margem, no formato do `total`. */
function shapeTotal(source) {
    const total = {};
    for (const m of MEASURE_FIELDS) total[m] = Number(source?.[m] ?? 0);
    total.margin_pct = margin(total.profit, total.sales);
    return total;
}

/** Desempate fixo: chaves e depois rótulos, por código de caractere (nulo = vazio). */
function tieBreaker(depth) {
    const fields = [];
    for (let i = 0; i < depth; i += 1) fields.push(`k${i}`);
    for (let i = 0; i < depth; i += 1) fields.push(`l${i}`);
    return (a, b) => {
        for (const f of fields) {
            const x = a[f] ?? '';
            const y = b[f] ?? '';
            if (x !== y) return x < y ? -1 : 1;
        }
        return 0;
    };
}

/**
 * Linhas da consulta do nível → nível materializado (o que vai para o cache).
 *
 * @param {Object[]} rawRows - linhas de `levelSelect` (com `is_total`)
 * @param {Array} levels - saída de `resolveLevels`
 * @param {Object} options
 * @param {number} options.maxRows - teto; acima → 422
 * @param {number} [options.uid] - identidade do retrato (chave das visões ordenadas)
 * @param {string|null} [options.dataAte] - `data_ate` do manifesto desta versão
 * @throws {AppError} 422 `BIPP_PIVOT_TOO_LARGE`
 */
function buildLevel(rawRows, levels, { maxRows, uid = 0, dataAte = null }) {
    const depth = levels.length;
    let totalRaw = null;
    const detail = [];
    for (const raw of rawRows) {
        if (Number(raw.is_total) === 1) totalRaw = raw;
        else detail.push(raw);
    }
    if (detail.length > maxRows) throw tooLargeError(maxRows);

    const total = shapeTotal(totalRaw);
    const rows = detail.map((raw) => {
        const row = {};
        for (let i = 0; i < depth; i += 1) {
            row[`k${i}`] = raw[`k${i}`] ?? null;
            row[`l${i}`] = raw[`l${i}`] ?? null;
        }
        for (const m of MEASURE_FIELDS) row[m] = Number(raw[m] ?? 0);
        row.margin_pct = margin(row.profit, row.sales);
        row.share_pct = pct(row.sales, total.sales);
        return row;
    });

    // Ordem guardada = ordem padrão (venda decrescente + desempate): a visão
    // padrão não precisa reordenar nada.
    const tie = tieBreaker(depth);
    rows.sort((a, b) => (b.sales - a.sales) || tie(a, b));

    let maxSales = 0;
    for (const row of rows) if (row.sales > maxSales) maxSales = row.sales;

    return {
        uid,
        ids: levels.map(l => l.id),
        depth,
        rows,
        total,
        maxSales,
        dataAte,
        /** Calculados sob demanda e guardados com o nível (morrem com ele). */
        derived: { ranks: {}, search: null },
    };
}

/**
 * Chave de ordenação que reproduz o collator pt-BR (`base`, `numeric`) com
 * comparação simples de string, ~10x mais rápida: sem acento (NFKD, então "º"
 * vira "o"), sem maiúscula, números com zeros à esquerda até 20 dígitos (ordem
 * numérica) e espaço < pontuação < dígito < letra, como no ICU. Chaves iguais
 * são desempatadas pelo próprio collator. Medido em 2026-12-18: 111 mil
 * rótulos levavam ~1,3 s só com o collator (event loop parado).
 */
const NON_ASCII = /[^\x00-\x7f]/;
const DIACRITICS = /\p{Diacritic}/gu;
const WHITESPACE = /\s/;
const ZEROS = '00000000000000000000';

function collationKey(text) {
    let s = String(text);
    if (NON_ASCII.test(s)) s = s.normalize('NFKD').replace(DIACRITICS, '');
    s = s.toLowerCase();
    // Uma passada só: letras copiadas em bloco, números com zeros à esquerda,
    // espaço → \u0001 e qualquer outro sinal → \u0002 + o sinal.
    let out = '';
    let start = 0;
    let i = 0;
    while (i < s.length) {
        const c = s.charCodeAt(i);
        if (c >= 97 && c <= 122) {
            i += 1;
            continue;
        }
        out += s.slice(start, i);
        if (c >= 48 && c <= 57) {
            let end = i;
            while (end < s.length && s.charCodeAt(end) >= 48 && s.charCodeAt(end) <= 57) end += 1;
            let first = i;
            while (first < end - 1 && s.charCodeAt(first) === 48) first += 1;
            const digits = s.slice(first, end);
            out += digits.length < ZEROS.length ? ZEROS.slice(digits.length) + digits : digits;
            i = end;
        } else {
            out += WHITESPACE.test(s[i]) ? '\u0001' : `\u0002${s[i]}`;
            i += 1;
        }
        start = i;
    }
    return out + s.slice(start);
}

/** Ranking de texto (rótulos ou chaves de todos os níveis), calculado uma vez por nível. */
function textRank(level, kind) {
    if (level.derived.ranks[kind]) return level.derived.ranks[kind];
    const fields = [];
    for (let i = 0; i < level.depth; i += 1) fields.push(`${kind}${i}`);
    const read = kind === 'l' ? displayLabel : (v => (v === null || v === undefined ? '' : String(v)));
    const values = level.rows.map(row => fields.map(f => read(row[f])));
    // Níveis separados por \u0000 (o menor caractere): "A" antes de "AB" em cada nível.
    const keys = values.map(parts => parts.map(collationKey).join('\u0000'));
    const exact = (a, b) => {
        for (let j = 0; j < fields.length; j += 1) {
            const c = collator.compare(values[a][j], values[b][j]);
            if (c !== 0) return c;
        }
        return 0;
    };
    const compare = (a, b) => {
        if (keys[a] !== keys[b]) return keys[a] < keys[b] ? -1 : 1;
        return exact(a, b);
    };
    const order = level.rows.map((_, i) => i).sort(compare);
    const rank = new Int32Array(level.rows.length);
    let current = 0;
    for (let i = 0; i < order.length; i += 1) {
        if (i > 0 && compare(order[i - 1], order[i]) !== 0) current = i;
        rank[order[i]] = current;
    }
    level.derived.ranks[kind] = rank;
    return rank;
}

/** Rótulo normalizado do ÚLTIMO nível de cada linha (onde o `q` procura). */
function searchIndex(level) {
    if (!level.derived.search) {
        const field = `l${level.depth - 1}`;
        level.derived.search = level.rows.map(row => normalizeText(displayLabel(row[field])));
    }
    return level.derived.search;
}

/** Comparador de índices de linha para (by, dir), da tabela fixa `SORTS`. */
function comparator(level, by, dir) {
    const def = SORTS[by];
    const sign = dir === 'asc' ? 1 : -1;
    const rows = level.rows;
    const tie = tieBreaker(level.depth);
    if (def.text) {
        const rank = textRank(level, def.text);
        return (a, b) => ((rank[a] - rank[b]) * sign) || tie(rows[a], rows[b]);
    }
    const field = def.field;
    return (a, b) => {
        const x = rows[a][field];
        const y = rows[b][field];
        if (x === null || y === null) {
            if (x === y) return tie(rows[a], rows[b]);
            return x === null ? 1 : -1; // nulos no fim, nas duas direções
        }
        return ((x - y) * sign) || tie(rows[a], rows[b]);
    };
}

/** Soma das medidas das linhas `idx` (o "Total filtrado"). */
function sumRows(rows, idx) {
    const sums = {};
    for (const m of MEASURE_FIELDS) sums[m] = 0;
    for (const i of idx) for (const m of MEASURE_FIELDS) sums[m] += rows[i][m];
    for (const m of MEASURE_FIELDS) sums[m] = clean(sums[m]);
    sums.margin_pct = margin(sums.profit, sums.sales);
    return sums;
}

/**
 * Visão ordenada/filtrada do nível: índices das linhas na ordem pedida.
 * `idx` null = a ordem guardada, todas as linhas (sem custo).
 *
 * @param {Object} level - `buildLevel`
 * @param {{ by: string, dir: 'asc'|'desc', q: string|null }} options
 * @returns {{ idx: Int32Array|null, count: number, filtered: null|{ row_count: number, total: Object } }}
 */
function buildView(level, { by, dir, q }) {
    const needle = q ? normalizeText(q) : null;
    let idx = null;
    if (needle) {
        const search = searchIndex(level);
        idx = [];
        for (let i = 0; i < search.length; i += 1) if (search[i].includes(needle)) idx.push(i);
    }
    const storedOrder = SORTS[by].field === 'sales' && dir === 'desc';
    if (!storedOrder) {
        if (!idx) idx = level.rows.map((_, i) => i);
        idx.sort(comparator(level, by, dir));
    }
    return {
        idx: idx ? Int32Array.from(idx) : null,
        count: idx ? idx.length : level.rows.length,
        filtered: needle ? { row_count: idx.length, total: sumRows(level.rows, idx) } : null,
    };
}

/** Linha `position` da visão. */
const rowAt = (level, view, position) => level.rows[view.idx ? view.idx[position] : position];

/** Página da visão: `page` além da última → `rows: []`, `has_more: false`. */
function pageOf(level, view, page, pageSize) {
    const pages = Math.ceil(view.count / pageSize);
    const start = (page - 1) * pageSize;
    const end = Math.min(start + pageSize, view.count);
    const rows = [];
    for (let i = start; i < end; i += 1) rows.push(rowAt(level, view, i));
    return { page, page_size: pageSize, pages, has_more: page < pages, rows };
}

/** Todas as linhas da visão, na ordem (exportação). */
function* viewRows(level, view) {
    for (let i = 0; i < view.count; i += 1) yield rowAt(level, view, i);
}

/**
 * Ordem padrão (sem `sort`): `sales desc`; último nível de tempo → `key asc`.
 * Com `sort` sem `dir`: `asc` em texto, `desc` em número.
 */
function resolveSort(levels, sort, dir) {
    if (!sort) {
        return TIME_LEVELS.has(levels[levels.length - 1].id) ? { by: 'key', dir: 'asc' } : { by: 'sales', dir: 'desc' };
    }
    if (!SORTS[sort]) throw new BadRequestError(`O campo 'sort' deve ser um destes valores: ${SORT_KEYS.join(', ')}.`);
    return { by: sort, dir: dir || (SORTS[sort].text ? 'asc' : 'desc') };
}

/**
 * Parâmetros do pivô (já validados pelo schema). `page` presente liga o modo
 * paginado; sem ele, é o modo antigo (D23).
 *
 * `version` com espaço: um `+` do fuso (`+00:00`) que chegou sem
 * `encodeURIComponent` vira espaço na query string; volta a ser `+`.
 */
function parsePivotOptions(q = {}) {
    if (q.dir && !q.sort) throw new BadRequestError("O campo 'dir' só vale junto com 'sort'.");
    const text = q.q === undefined || q.q === null ? '' : String(q.q).trim();
    return {
        paged: q.page !== undefined && q.page !== '',
        page: q.page ? Number(q.page) : 1,
        pageSize: Math.min(q.page_size ? Number(q.page_size) : DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE),
        sort: q.sort || null,
        dir: q.dir || null,
        q: text || null,
        version: q.version ? String(q.version).replace(' ', '+') : null,
    };
}

/** LRU pequeno e síncrono das visões ordenadas/filtradas (o peso é só um array de inteiros). */
function createViewCache(maxEntries = 30) {
    const entries = new Map();
    return {
        get(key) {
            if (!entries.has(key)) return undefined;
            const value = entries.get(key);
            entries.delete(key);
            entries.set(key, value);
            return value;
        },
        set(key, value) {
            entries.set(key, value);
            if (entries.size > maxEntries) entries.delete(entries.keys().next().value);
        },
        size: () => entries.size,
    };
}

module.exports = {
    resolveLevels, levelSelect, describeDimensions, describeLevels, buildLevel, buildView, pageOf, viewRows,
    resolveSort, parsePivotOptions, createViewCache, normalizeText, displayLabel, collationKey, margin, pct,
    tooLargeError, versionChangedError,
    DIMENSIONS, MEASURES, MEASURE_FIELDS, SORTS, SORT_KEYS, MAX_LEVELS, MAX_ROWS, DEFAULT_PIVOT_MAX_ROWS,
    DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE, NO_LABEL, TIME_LEVELS,
};
