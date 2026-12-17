/**
 * @fileoverview Tipos de identificador do ativo (`gapp_identifier_type`).
 *
 * - O código (ex.: SERIAL, PATRIMONIO, IMEI) é a chave: maiúsculas, números e
 *   `_`, de 2 a 30. Não muda depois de cadastrado. `SEM_IDENTIFICACAO` é
 *   reservado da auditoria.
 * - Qualquer tipo pode ser o identificador principal e satisfaz a
 *   obrigatoriedade (`identifier-primary.rules`, `identifier-required.rules`).
 * - Tipo do sistema (`is_system = 1`; de início SERIAL e PATRIMONIO) não se
 *   desativa. O campo só se muda pelo banco: a API nunca o grava.
 * - Tipo desativado não entra em cadastro novo; o que já existe continua
 *   valendo (lista, remoção, conferência da auditoria).
 *
 * @module modules/global/domain/gapp/active-identifier/identifier-type.rules
 */

const { AppError } = require('../../../../../errors/app.error');

const CODE_PATTERN = /^[A-Z0-9_]{2,30}$/;
const NO_IDENTIFIER = 'SEM_IDENTIFICACAO';
const MAX_DESCRIPTION = 80;

const TYPE_EXISTS_CODE = 'GAPP_IDENTIFIER_TYPE_EXISTS';
const TYPE_EXISTS_MESSAGE = 'Já existe um tipo de identificador com este código.';
const TYPE_UNKNOWN_CODE = 'GAPP_IDENTIFIER_TYPE_UNKNOWN';
const TYPE_INACTIVE_CODE = 'GAPP_IDENTIFIER_TYPE_INACTIVE';
const TYPE_SYSTEM_CODE = 'GAPP_IDENTIFIER_TYPE_SYSTEM';

const toFlag = value => (value === true || Number(value) === 1 ? 1 : 0);
const isActiveType = type => Number(type?.status_type) === 1;

/** Código em maiúsculas, sem espaços nas pontas. @returns {{ value?: string, error?: string }} */
function normalizeTypeCode(raw) {
    const code = String(raw ?? '').trim().toUpperCase();
    if (!CODE_PATTERN.test(code)) {
        return { error: 'O código do tipo deve ter de 2 a 30 caracteres: letras sem acento, números ou _ (ex.: IMEI).' };
    }
    if (code === NO_IDENTIFIER) return { error: `O código ${NO_IDENTIFIER} é reservado da auditoria.` };
    return { value: code };
}

/**
 * Campos editáveis; o que não vier fica como está em `current` (PUT parcial).
 * @returns {{ value?: { description: string, status_type: 0|1 }, error?: string }}
 */
function normalizeTypeFields(data = {}, current = {}) {
    const description = String(data.description ?? current.description ?? '').trim();
    if (!description) return { error: 'Informe a descrição do tipo.' };
    if (description.length > MAX_DESCRIPTION) return { error: `A descrição deve ter no máximo ${MAX_DESCRIPTION} caracteres.` };
    return {
        value: {
            description,
            status_type: toFlag(data.status_type ?? current.status_type ?? 1),
        },
    };
}

/** Tipo do sistema: dá para mudar a descrição, não desativar. @throws {AppError} 409 */
function assertSystemChange(current, next) {
    if (Number(current.is_system) !== 1 || next.status_type === 1) return;
    throw new AppError('Tipo do sistema: dá para mudar a descrição, mas não desativar.', 409, { code: TYPE_SYSTEM_CODE });
}

/**
 * Tipo informado num identificador. `requireActive` no cadastro novo.
 * @throws {AppError} 400
 */
function assertUsableType(type, code, { requireActive = true } = {}) {
    if (!type) throw new AppError(`Tipo de identificador não cadastrado: ${code}.`, 400, { code: TYPE_UNKNOWN_CODE });
    if (requireActive && !isActiveType(type)) {
        throw new AppError(`O tipo de identificador "${type.description}" está desativado.`, 400, { code: TYPE_INACTIVE_CODE });
    }
}

module.exports = {
    NO_IDENTIFIER, TYPE_EXISTS_CODE, TYPE_EXISTS_MESSAGE, TYPE_UNKNOWN_CODE, TYPE_INACTIVE_CODE, TYPE_SYSTEM_CODE,
    toFlag, isActiveType, normalizeTypeCode, normalizeTypeFields, assertSystemChange, assertUsableType,
};
