/**
 * @fileoverview Identificador principal do ativo GAPP = número de série.
 *
 * - Só número de série (SERIAL) pode ser o principal; patrimônio nunca.
 * - O número de série do cadastro vira o principal sozinho; o primeiro número
 *   de série cadastrado num ativo sem principal também.
 * - O último número de série de um ativo (que não é veículo) não se remove:
 *   cadastre outro antes. Trocar o principal, por consequência, só entre
 *   números de série.
 * - Saindo o principal, assume o número de série mais antigo que restar; sem
 *   nenhum, o ativo fica sem principal (patrimônio não assume).
 * - Ativo sem número de série (os registrados antes da regra, sem nenhum
 *   identificador ou só com patrimônio): o próximo identificador tem de ser
 *   número de série. Veículo fica livre.
 *
 * Ativos antigos: gapp-identificador-principal-serie.sql (fora do repo).
 *
 * @module modules/global/domain/gapp/active-identifier/identifier-primary.rules
 */

const { AppError } = require('../../../../../errors/app.error');

const PRIMARY_TYPE = 'SERIAL';
const PRIMARY_NOT_SERIAL_CODE = 'GAPP_ACTIVE_IDENTIFIER_PRIMARY_SERIAL_ONLY';
const LAST_SERIAL_CODE = 'GAPP_ACTIVE_IDENTIFIER_LAST_SERIAL';
const SERIAL_FIRST_CODE = 'GAPP_ACTIVE_IDENTIFIER_SERIAL_FIRST';
const PRIMARY_NOT_SERIAL_MESSAGE = 'Só o número de série pode ser o identificador principal; patrimônio não.';

const isSerial = identifier => (identifier?.identifier_type ?? identifier?.type) === PRIMARY_TYPE;
const isPrimary = row => Number(row?.is_primary) === 1;

/** Ordem de cadastro (o mais antigo primeiro), independente da ordem da consulta. */
const time = value => (value ? new Date(value).getTime() || 0 : 0);
const byAge = (a, b) => time(a.created_at) - time(b.created_at) || Number(a.identifier_id) - Number(b.identifier_id);

/** Número de série mais antigo da lista (quem assume o principal), ou `null`. */
function oldestSerial(rows) {
    return [...rows].filter(isSerial).sort(byAge)[0] ?? null;
}

/** O ativo já tem um número de série como principal? */
const hasSerialPrimary = rows => rows.some(row => isPrimary(row) && isSerial(row));

/** Patrimônio como principal. @throws {AppError} 409 */
function assertCanBePrimary(identifier) {
    if (isSerial(identifier)) return;
    throw new AppError(PRIMARY_NOT_SERIAL_MESSAGE, 409, { code: PRIMARY_NOT_SERIAL_CODE });
}

/**
 * Lista do cadastro do ativo novo: qual item vira o principal (índice), ou -1
 * quando não há número de série. Patrimônio marcado como principal é recusado.
 * @param {{ type: string, isPrimary: boolean }[]} items
 */
function newAssetPrimaryIndex(items) {
    if (items.some(item => item.isPrimary && !isSerial(item))) {
        throw new AppError(PRIMARY_NOT_SERIAL_MESSAGE, 400, { code: PRIMARY_NOT_SERIAL_CODE });
    }
    const marked = items.findIndex(item => item.isPrimary);
    return marked >= 0 ? marked : items.findIndex(isSerial);
}

/**
 * Remoção do último número de série de ativo que não é veículo.
 * @param {object[]} rows identificadores atuais do ativo
 * @param {object} target o que vai sair
 * @param {boolean} vehicle
 * @throws {AppError} 409
 */
function assertCanRemoveSerial(rows, target, vehicle) {
    if (vehicle || !isSerial(target)) return;
    const others = rows.filter(row => isSerial(row) && Number(row.identifier_id) !== Number(target.identifier_id));
    if (others.length) return;
    throw new AppError('Este é o único número de série do ativo: cadastre outro número de série antes de remover este.', 409, { code: LAST_SERIAL_CODE });
}

/** Ativo sem número de série: o próximo identificador precisa ser um? */
const needsSerialFirst = (rows, identifier) => !isSerial(identifier) && !rows.some(isSerial);

/**
 * Patrimônio em ativo que ainda não tem número de série.
 * @throws {AppError} 409
 */
function assertSerialFirst(rows, identifier, vehicle) {
    if (vehicle || !needsSerialFirst(rows, identifier)) return;
    throw new AppError('Este ativo ainda não tem número de série: cadastre o número de série primeiro. Depois o patrimônio fica liberado.', 409, {
        code: SERIAL_FIRST_CODE,
    });
}

module.exports = {
    PRIMARY_TYPE, PRIMARY_NOT_SERIAL_CODE, LAST_SERIAL_CODE, SERIAL_FIRST_CODE,
    isSerial, oldestSerial, hasSerialPrimary, assertCanBePrimary, newAssetPrimaryIndex, assertCanRemoveSerial,
    needsSerialFirst, assertSerialFirst,
};
