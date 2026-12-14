/**
 * @fileoverview Regras puras do detalhe de manutenção (despesa tipo 2).
 *
 * - Valor total da despesa = mão de obra + itens/peças. A conta é feita em
 *   centavos: comparar reais em ponto flutuante recusava somas corretas
 *   (0,1 + 0,2 ≠ 0,3).
 * - O total dos itens é recalculado a partir da lista (`list_parts.list`):
 *   o `value_parts` enviado pela tela não é a fonte da verdade.
 * - Sem garantia, o prazo vira `null` (em vez de recusar); com garantia, o
 *   prazo é obrigatório.
 * - Data/número vazios ('') viram `null`: o MySQL recusa '' em DATE.
 *
 * @module modules/global/domain/gapp/expenses/maintenance-detail.rules
 */

'use strict';

const toCents = value => Math.round((Number(value) || 0) * 100);

const emptyToNull = value => (value === '' || value === undefined ? null : value);

/** "R$ 1.234,50" a partir de centavos. */
const formatCents = cents => (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

/** Soma (em centavos) de valor × quantidade dos itens. */
const partsCents = list => list.reduce((sum, item) => sum + Math.round(toCents(item?.value) * (Number(item?.quantity) || 0)), 0);

/** Detalhe pronto para gravar: valores numéricos, garantia 0/1 e vazios como null. */
function normalizeMaintenanceDetail(detail = {}) {
    const list = Array.isArray(detail.list_parts?.list) ? detail.list_parts.list : null;
    const warranty = Number(detail.warranty) === 1 ? 1 : 0;
    return {
        ...detail,
        service_value: toCents(detail.service_value) / 100,
        value_parts: (list ? partsCents(list) : toCents(detail.value_parts)) / 100,
        warranty,
        validity: warranty ? emptyToNull(detail.validity) : null,
        date_next: emptyToNull(detail.date_next),
        km_day: emptyToNull(detail.km_day),
        km_next: emptyToNull(detail.km_next),
    };
}

/**
 * Motivo para recusar o detalhe (já normalizado), ou `null`.
 * @param {number|string} totalValue valor total da despesa
 */
function maintenanceError(totalValue, detail) {
    if (detail.warranty === 1 && !detail.validity) return 'Informe o prazo da garantia.';
    const total = toCents(totalValue);
    const informed = toCents(detail.service_value) + toCents(detail.value_parts);
    if (informed === total) return null;
    const gap = formatCents(Math.abs(total - informed));
    return informed < total
        ? `Faltam ${gap} para fechar o valor total (${formatCents(total)}): mão de obra e itens somam ${formatCents(informed)}.`
        : `Mão de obra e itens (${formatCents(informed)}) passam ${gap} do valor total (${formatCents(total)}).`;
}

module.exports = { toCents, normalizeMaintenanceDetail, maintenanceError };
