'use strict';

/**
 * @fileoverview Junta as peças da análise de Lucratividade (o que a planilha e
 * o PDF consomem). Porte de `motor/gerar.py:montar_contexto`, sem os textos
 * (que ficam em `report-texts`).
 *
 * @module modules/global/domain/acpp/report/profitability-analysis
 */

const {
    analyzeMargin, productNames, byProduct, bySupplier, byChannel, byDepartment, cadastreAlerts,
} = require('./margin-bridge');
const { analyzeValidity } = require('./validity');

/**
 * @param {{
 *   sales: import('./report-data').SalesRow[],
 *   validity: ReturnType<typeof import('./report-data').splitValidity>['validity'],
 *   verbas?: Map<number, {verba0:number, verba1:number}>,
 * }} input
 */
function buildProfitabilityAnalysis({ sales, validity, verbas = new Map() }) {
    const margin = analyzeMargin(sales);
    const names = productNames(sales);
    const products = byProduct(margin.leaves, names, verbas);
    let validityAnalysis = null;
    try {
        validityAnalysis = analyzeValidity(validity, sales);
    } catch {
        validityAnalysis = null; // informativo: não derruba a análise (como no Python)
    }
    return {
        totals: margin.totals,
        leaves: margin.leaves,
        b2bLeaves: margin.b2bLeaves,
        /** Cadastro de todo produto vendido (inclui B2B), para nomear linhas. */
        names,
        products,
        departments: byDepartment(margin.leaves),
        channels: byChannel(margin.leaves),
        suppliers: bySupplier(products, margin.totals.recurring.sales1),
        alerts: cadastreAlerts(margin.allLeaves, names, verbas),
        validity: validityAnalysis,
    };
}

module.exports = { buildProfitabilityAnalysis };
