'use strict';

/**
 * @fileoverview Exportação do pivô do ACPP (D19, 2026-12-18): a planilha com
 * TODAS as linhas do recorte, na ordem e com o filtro de rótulo da tela, da
 * mesma versão. Aqui fica só o conteúdo (colunas, valores, total, aba "Sobre",
 * célula de CSV); quem escreve o arquivo em fluxo é
 * `infrastructure/pivot-export.writer.js`.
 *
 * - Colunas fixas, todas (não seguem as colunas ocultas da tela, de propósito:
 *   a planilha é para somar e conferir).
 * - Linha de total (só `.xlsx`): `total` (sem `q`) ou `filtered.total` (com
 *   `q`) — os mesmos números do rodapé e dos KPIs. "% do nível" = 100 ou
 *   venda filtrada ÷ venda do nível.
 * - CSV sem linha de total (regra de todas as telas), e texto que começa com
 *   `=`, `+`, `-`, `@`, tab ou CR leva `'` na frente (injeção de fórmula).
 * - Nome do arquivo só com ids de nível da lista branca.
 *
 * @module modules/bipp/application/acpp/acpp-pivot-export
 */

const { displayLabel, viewRows, pct, SORTS } = require('./acpp-pivot');

/** Colunas de medida, na ordem da tela. `kind` decide o formato (R$, número). */
const MEASURE_COLUMNS = Object.freeze([
    { header: 'Venda', kind: 'money', field: 'sales' },
    { header: '% do nível', kind: 'number', field: 'share_pct' },
    { header: 'Lucratividade', kind: 'money', field: 'profit' },
    { header: 'Margem', kind: 'number', field: 'margin_pct' },
    { header: 'Quantidade', kind: 'number', field: 'qty' },
    { header: 'Custo líquido', kind: 'money', field: 'net_cost' },
    { header: 'Impostos', kind: 'money', field: 'taxes' },
    { header: 'Venda em promoção', kind: 'money', field: 'promo_sales' },
]);

/** Nome dos filtros da URL na aba "Sobre". */
const FILTER_NAMES = Object.freeze({
    store: 'Loja', channel: 'Canal', cat1: 'Departamento', cat2: 'Categoria', cat3: 'Subcategoria',
    buyer: 'Comprador', supplier: 'Fornecedor', product: 'Produto', promo: 'Promoção', year: 'Ano',
    month: 'Mês', date_from: 'Data inicial', date_to: 'Data final',
});

const MIN_WIDTH = 8;
const MAX_WIDTH = 60;

/** Texto que, aberto no Excel/LibreOffice, viraria fórmula. */
const FORMULA_START = /^[=+\-@\t\r]/;

/** Célula de texto do CSV: protegida contra fórmula, entre aspas, aspas dobradas. */
function csvText(value) {
    let text = String(value ?? '');
    if (FORMULA_START.test(text)) text = `'${text}`;
    return `"${text.replace(/"/g, '""')}"`;
}

/** Célula numérica do CSV: vírgula decimal (o mesmo `csvCell` do front); vazio = `""`. */
function csvNumber(value) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return '""';
    return Number.isInteger(value) ? String(value) : String(value).replace('.', ',');
}

/** Uma linha do CSV (sem o CRLF). */
function csvLine(columns, values) {
    return values.map((value, i) => (columns[i].kind === 'text' ? csvText(value) : csvNumber(value))).join(';');
}

/** Rótulo de cada nível + as medidas. */
function exportColumns(levels) {
    return [
        ...levels.map((lv, i) => ({ header: lv.name, kind: 'text', field: `l${i}` })),
        ...MEASURE_COLUMNS,
    ];
}

/** Valores de uma linha, na ordem das colunas. */
function rowValues(columns, row) {
    return columns.map(c => (c.kind === 'text' ? displayLabel(row[c.field]) : (row[c.field] ?? null)));
}

/** AAAA-MM-DD no fuso do processo (o container roda em America/Sao_Paulo). */
function localDate(now) {
    const pad = n => String(n).padStart(2, '0');
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** Largura das colunas do `.xlsx`, a partir do conteúdo (texto) ou fixa (números). */
function columnWidths(columns, rows) {
    const widths = columns.map(c => Math.max(MIN_WIDTH, c.header.length + 2, c.kind === 'money' ? 18 : 12));
    columns.forEach((c, i) => {
        if (c.kind !== 'text') return;
        let longest = widths[i];
        for (const row of rows) {
            const size = displayLabel(row[c.field]).length + 2;
            if (size > longest) longest = size;
            if (longest >= MAX_WIDTH) break;
        }
        widths[i] = Math.min(MAX_WIDTH, longest);
    });
    return widths;
}

/**
 * Conteúdo da exportação a partir da visão da tela (`getPivotView`).
 *
 * @param {Object} found - saída de `AcppUseCases.getPivotView`
 * @param {Object} options
 * @param {string} [options.totalLabel] - texto da linha de total (padrão "Total" / "Total filtrado")
 * @param {Object} [options.query] - `req.query` (filtros da URL, para a aba "Sobre")
 * @param {Date} [options.now]
 */
function buildExportTable(found, { totalLabel, query = {}, now = new Date() } = {}) {
    const { version, levels, level, view, sort, q } = found;
    const columns = exportColumns(levels);
    const filtered = view.filtered;
    const total = filtered ? filtered.total : level.total;
    const label = totalLabel ? String(totalLabel) : (filtered ? 'Total filtrado' : 'Total');

    const totalRow = columns.map((c, i) => {
        if (c.kind === 'text') return i === 0 ? label : '';
        if (c.field === 'share_pct') return filtered ? pct(total.sales, level.total.sales) : 100;
        return total[c.field] ?? null;
    });

    const filters = Object.keys(FILTER_NAMES)
        .filter(key => query[key] !== undefined && query[key] !== '')
        .map(key => [`Filtro: ${FILTER_NAMES[key]}`, String(query[key])]);

    const about = [
        ['App', 'ACPP — Lucratividade (BIPP)'],
        ['Versão da carga', String(version)],
        ['Dados até', level.dataAte ? String(level.dataAte) : '—'],
        ['Gerado em', now.toLocaleString('pt-BR')],
        ['Níveis', levels.map(l => l.name).join(' > ')],
        ...(filters.length ? filters : [['Filtros', 'nenhum (lojas da análise)']]),
        ['Ordenação', `${SORTS[sort.by].name} (${sort.dir === 'asc' ? 'crescente' : 'decrescente'})`],
        ['Filtro de rótulo', q ? String(q) : '—'],
        ['Linhas', view.count],
    ];

    return {
        columns,
        rowCount: view.count,
        /** Valores de cada linha, na ordem da tela (gerador: nada é copiado). */
        rows: () => (function* values() {
            for (const row of viewRows(level, view)) yield rowValues(columns, row);
        }()),
        widths: () => columnWidths(columns, viewRows(level, view)),
        totalRow,
        about,
        fileName: ext => `BIPP_ACPP_${levels.map(l => l.id).join('-')}_${localDate(now)}.${ext}`,
    };
}

module.exports = {
    buildExportTable, exportColumns, rowValues, csvText, csvNumber, csvLine, MEASURE_COLUMNS, FORMULA_START,
};
