/**
 * @fileoverview Cadastro em lote de ativos sem tipo (GAPP).
 *
 * `quantity` > 1 no POST grava N ativos iguais. Só para ativo genérico: veículo,
 * smartphone, SIM e seguro têm dados que são de um ativo só (placa, IMEI,
 * linha, apólice), e os identificadores (patrimônio/série) também — por isso o
 * lote recusa todos eles. Colaborador vinculado sem termo (`assignees`) também
 * é recusado: cada ativo do lote seria entregue a alguém diferente.
 *
 * @module modules/global/domain/gapp/active-batch.rules
 */

'use strict';

/** Teto de ativos por lote. */
const MAX_BATCH = 50;

const hasData = value => value != null && (typeof value !== 'object' || Object.keys(value).length > 0);

/** Quantidade pedida: 1 quando ausente. */
const batchQuantity = data => Number(data?.quantity ?? 1);

/**
 * Motivo para recusar o lote, ou `null`.
 * @param {object} data corpo do POST
 * @returns {string|null}
 */
function batchError(data) {
    const quantity = batchQuantity(data);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_BATCH) {
        return `A quantidade deve ser um número inteiro de 1 a ${MAX_BATCH}.`;
    }
    if (quantity === 1) return null;
    if (data.active_id) return 'A quantidade só vale no cadastro de ativo novo.';
    if (Number(data.is_vehicle) === 1 || ['vehicle', 'insurance', 'smartphone', 'sim'].some(key => hasData(data[key]))) {
        return 'Vários ativos de uma vez só para ativo sem tipo (sem veículo, smartphone, cartão SIM ou seguro).';
    }
    if (Array.isArray(data.identifiers) && data.identifiers.length) {
        return 'Vários ativos de uma vez não aceitam identificadores: cada ativo tem o seu. Cadastre-os depois, em cada ativo.';
    }
    if (Array.isArray(data.assignees) && data.assignees.length) {
        return 'Vários ativos de uma vez não aceitam colaboradores vinculados. Vincule depois, em cada ativo.';
    }
    return null;
}

/** Aviso de lote interrompido: os já gravados ficam (não há como desfazer pela procedure). */
const batchWarning = (ids, total, reason) =>
    `${ids.length} de ${total} ativos registrados (#${ids[0]} a #${ids[ids.length - 1]}). O restante não foi gravado (${reason}).`;

module.exports = { MAX_BATCH, batchQuantity, batchError, batchWarning };
