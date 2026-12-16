/**
 * @fileoverview Identificador obrigatório no ativo (GAPP) e veículo fora da
 * auditoria.
 *
 * - Todo ativo, exceto veículo (`is_vehicle = 1`), precisa de pelo menos um
 *   identificador, de qualquer tipo cadastrado (patrimônio, número de série...).
 * - Cadastro em lote: um identificador por ativo — a lista tem de ter
 *   exatamente `quantity` itens; o ativo i recebe o identificador i.
 * - Edição completa de ativo antigo sem identificador é recusada até cadastrar
 *   um. O ativar/desativar do menu (só `status_active`) continua livre.
 * - O último identificador de um ativo que não é veículo não se remove.
 * - Veículo não é auditado: sai da abertura automática, é recusado na manual e
 *   na conferência (identificar / incluir "não previsto"). Auditorias já
 *   abertas com veículo terminam como começaram.
 *
 * @module modules/global/domain/gapp/active-identifier/identifier-required.rules
 */

const { AppError } = require('../../../../../errors/app.error');
const { batchQuantity } = require('../active-batch.rules');

const REQUIRED_CODE = 'GAPP_ACTIVE_IDENTIFIER_REQUIRED';
const REQUIRED_MESSAGE = 'Todo ativo, exceto veículo, precisa de pelo menos um identificador (patrimônio, número de série ou outro tipo cadastrado).';

const isVehicle = asset => Number(asset?.is_vehicle) === 1;

/** PUT do ativar/desativar do menu: só `active_id`, `status_active` e o motivo da desativação. */
const STATUS_ONLY_KEYS = new Set(['active_id', 'status_active', 'status_reason']);
const isStatusOnlyPayload = (data = {}) =>
    Object.keys(data).filter(key => data[key] !== undefined).every(key => STATUS_ONLY_KEYS.has(key));

/**
 * Cadastro (POST): motivo para recusar os identificadores enviados, ou `null`.
 * @param {object} data corpo do POST
 * @param {boolean} vehicle o ativo é veículo
 */
function newAssetIdentifierError(data, vehicle) {
    if (vehicle) return null;
    const count = Array.isArray(data.identifiers) ? data.identifiers.length : 0;
    const quantity = batchQuantity(data);
    if (quantity > 1 && count !== quantity) {
        return `Informe um identificador por ativo: ${quantity} ativos, ${count} identificador(es) informado(s).`;
    }
    return count === 0 ? REQUIRED_MESSAGE : null;
}

/** Edição completa de ativo sem identificador. @throws {AppError} 409 */
function assertEditHasIdentifier(vehicle, identifierCount) {
    if (vehicle || identifierCount > 0) return;
    throw new AppError(`${REQUIRED_MESSAGE} Cadastre um na seção "Identificadores" e salve de novo.`, 409, { code: REQUIRED_CODE });
}

/** Remoção do último identificador. @throws {AppError} 409 GAPP_ACTIVE_IDENTIFIER_LAST */
function assertCanRemoveLast(asset) {
    if (isVehicle(asset)) return;
    throw new AppError('Este é o único identificador do ativo: cadastre outro antes de remover este (só veículo pode ficar sem identificador).', 409, {
        code: 'GAPP_ACTIVE_IDENTIFIER_LAST',
    });
}

const VEHICLE_NOT_AUDITED_CODE = 'GAPP_AUDIT_VEHICLE_NOT_AUDITED';

/** Veículo encontrado ou incluído durante a conferência. @throws {AppError} 409 */
function assertAuditable(row) {
    if (!isVehicle(row)) return;
    throw new AppError(`O ativo #${row.active_id} é um veículo: veículos não são auditados.`, 409, { code: VEHICLE_NOT_AUDITED_CODE });
}

/** Abertura manual com veículo na lista. @throws {AppError} 400 com os ids */
function assertNoVehicleChosen(rows) {
    const vehicles = rows.filter(isVehicle).map(row => Number(row.active_id));
    if (!vehicles.length) return;
    throw new AppError(`Veículos não são auditados. Tire da lista: ${vehicles.join(', ')}.`, 400, {
        code: VEHICLE_NOT_AUDITED_CODE, details: { active_ids: vehicles },
    });
}

module.exports = {
    REQUIRED_CODE, REQUIRED_MESSAGE, VEHICLE_NOT_AUDITED_CODE,
    isVehicle, isStatusOnlyPayload, newAssetIdentifierError,
    assertEditHasIdentifier, assertCanRemoveLast, assertAuditable, assertNoVehicleChosen,
};
