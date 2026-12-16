'use strict';

/**
 * @fileoverview Tabela dinâmica do GAPP — "abrir" os números nível a nível,
 * na ordem que a pessoa escolher (ex.: tipo de despesa > empresa > tipo de
 * ativo > ativo), como uma tabela dinâmica do Qlik.
 *
 * O servidor devolve as linhas já agrupadas no nível MAIS FUNDO escolhido; a
 * tela monta a árvore e soma para cima (todas as medidas são somas e
 * contagens, então somar para cima dá o mesmo que agrupar de novo).
 *
 * Nada vindo da tela vira SQL: a pessoa escolhe CHAVES desta lista branca, e
 * cada chave aponta para uma expressão fixa. Chave desconhecida → 400.
 *
 * @module modules/bipp/application/gapp/gapp-pivot
 */

const { AppError } = require('../../../../errors/app.error');

/** No máximo isto de níveis (e de linhas devolvidas, para não travar a tela). */
const MAX_LEVELS = 6;
const MAX_ROWS = 20_000;

/**
 * Dimensões por visão. `key` = valor que identifica a linha (vai para o
 * filtro); `label` = o texto. `filter` = nome do filtro da tela que a chave
 * alimenta, quando há um.
 */
const DIMENSIONS = Object.freeze({
    expense: {
        type:       { name: 'Tipo de despesa', key: 'exp_type_id_fk', label: 'description_type', filter: 'type' },
        company:    { name: 'Empresa', key: 'comp_id', label: 'fantasy_name', filter: 'company' },
        store:      { name: 'Loja', key: 'unit_id', label: 'unit_name', filter: 'store' },
        department: { name: 'Departamento', key: 'dep_name', label: 'dep_name' },
        asset_type: { name: 'Tipo de ativo', key: 'desc_active_type', label: 'desc_active_type' },
        class:      { name: 'Classe', key: 'id_active_class', label: 'desc_active_class', filter: 'class' },
        asset:      { name: 'Ativo', key: 'active_id', label: 'asset_label', filter: 'asset' },
        driver:     { name: 'Motorista', key: 'driver_id_fk', label: 'driver_username', filter: 'driver' },
        provider:   { name: 'Fornecedor', key: 'provider', label: 'provider' },
        year:       { name: 'Ano', key: 'exp_year', label: 'exp_year', filter: 'year' },
        month:      { name: 'Mês', key: "strftime(exp_month_start, '%Y-%m')", label: "strftime(exp_month_start, '%m/%Y')" },
        day:        { name: 'Dia', key: "strftime(CAST(exp_date AS DATE), '%Y-%m-%d')", label: "strftime(CAST(exp_date AS DATE), '%d/%m/%Y')" },
        // Uma linha por lançamento: o "linha a linha" no fim da tabela.
        expense:    {
            name: 'Lançamento',
            // "id:tipo" (ex.: "694:2"): a tela sabe, sem outra consulta, que o
            // lançamento é de manutenção e pode abrir as peças e serviços.
            key: "concat(expen_id, ':', exp_type_id_fk)",
            label: "concat_ws(' · ', strftime(CAST(exp_date AS DATE), '%d/%m/%Y'), description_type, nullif(trim(description), ''), provider, 'NF ' || number_nf)",
        },
    },
    asset: {
        company:    { name: 'Empresa', key: 'comp_id', label: 'fantasy_name', filter: 'company' },
        store:      { name: 'Loja', key: 'unit_id', label: 'unit_name', filter: 'store' },
        department: { name: 'Departamento', key: 'dep_name', label: 'dep_name' },
        asset_type: { name: 'Tipo de ativo', key: 'desc_active_type', label: 'desc_active_type' },
        class:      { name: 'Classe', key: 'id_active_class', label: 'desc_active_class', filter: 'class' },
        status:     { name: 'Situação', key: 'status_active', label: 'status_active' },
        age_band:   { name: 'Faixa de idade', key: 'faixa_idade', label: 'faixa_idade' },
        year:       { name: 'Ano de compra', key: 'purchase_year', label: 'purchase_year', filter: 'year' },
        month:      { name: 'Mês de compra', key: "strftime(CAST(date_purchase AS DATE), '%Y-%m')", label: "strftime(CAST(date_purchase AS DATE), '%m/%Y')" },
        day:        { name: 'Dia de compra', key: "strftime(CAST(date_purchase AS DATE), '%Y-%m-%d')", label: "strftime(CAST(date_purchase AS DATE), '%d/%m/%Y')" },
        asset:      { name: 'Ativo', key: 'active_id', label: 'asset_label', filter: 'asset' },
    },
});

/** Medidas por visão — todas somáveis para cima. */
const MEASURES = Object.freeze({
    expense: `
        count(*)::INTEGER                         AS qty,
        coalesce(sum(total_value), 0)::DOUBLE     AS value,
        coalesce(sum(discount), 0)::DOUBLE        AS discount,
        coalesce(sum(liter_qtd), 0)::DOUBLE       AS liters,
        coalesce(sum(km_driven), 0)::DOUBLE       AS km_driven,
        coalesce(sum(points), 0)::INTEGER         AS points`,
    asset: `
        count(*)::INTEGER                         AS qty,
        coalesce(sum(value_purchase), 0)::DOUBLE  AS value`,
});

/** Lista de níveis da tela → definições, conferindo a lista branca. */
function resolveLevels(scope, dims) {
    const available = DIMENSIONS[scope];
    if (!available) throw new AppError('Visão inválida.', 400, { code: 'BIPP_PIVOT_SCOPE' });
    const keys = String(dims || '').split(',').map(s => s.trim()).filter(Boolean);
    if (!keys.length || keys.length > MAX_LEVELS) {
        throw new AppError(`Escolha de 1 a ${MAX_LEVELS} níveis.`, 400, { code: 'BIPP_PIVOT_LEVELS' });
    }
    if (new Set(keys).size !== keys.length) {
        throw new AppError('Nível repetido.', 400, { code: 'BIPP_PIVOT_LEVELS' });
    }
    return keys.map((key) => {
        const def = available[key];
        if (!def) throw new AppError(`Nível desconhecido: ${key}.`, 400, { code: 'BIPP_PIVOT_LEVELS' });
        return { id: key, ...def };
    });
}

/** SELECT das chaves/rótulos (k0, l0, k1, l1...) e das medidas, sobre a visão `f`. */
function pivotSelect(scope, levels) {
    const cols = levels.map((lv, i) => `CAST(${lv.key} AS VARCHAR) AS k${i}, CAST(${lv.label} AS VARCHAR) AS l${i}`);
    return `SELECT ${cols.join(', ')}, ${MEASURES[scope]}
              FROM f
             GROUP BY ALL
             ORDER BY value DESC
             LIMIT ${MAX_ROWS + 1}`;
}

/** Catálogo para a tela: que níveis cada visão oferece. */
function describeDimensions() {
    return Object.fromEntries(Object.entries(DIMENSIONS).map(([scope, dims]) => [
        scope,
        Object.entries(dims).map(([id, d]) => ({ id, name: d.name, filter: d.filter ?? null })),
    ]));
}

module.exports = { resolveLevels, pivotSelect, describeDimensions, DIMENSIONS, MAX_LEVELS, MAX_ROWS };
