/**
 * @fileoverview Conferência pelo identificador (GAPP) — leitura livre.
 *
 * O auditor digita ou lê só o número: o tipo é opcional. Um mesmo número pode
 * existir em tipos diferentes (patrimônio "123" num ativo, série "123" em
 * outro); cada ativo encontrado vira um candidato e a tela pede para escolher.
 *
 * @module modules/global/domain/gapp/active-audit/audit-identify.rules
 */

const MAX_IDENTIFIER_LENGTH = 150;

/**
 * Número sem espaços nas pontas e, se veio, o tipo em maiúsculas.
 * @returns {{ value?: { type: string|null, value: string }, error?: string }}
 */
function normalizeIdentifyRead(data = {}) {
    const value = String(data.identifier_value ?? '').trim();
    if (!value) return { error: 'Informe o número do identificador.' };
    if (value.length > MAX_IDENTIFIER_LENGTH) return { error: `O identificador deve ter no máximo ${MAX_IDENTIFIER_LENGTH} caracteres.` };
    const type = String(data.identifier_type ?? '').trim().toUpperCase() || null;
    return { value: { type, value } };
}

/**
 * Um candidato por ativo: se o mesmo número aparece em mais de um tipo do
 * mesmo ativo, fica o principal (ou o primeiro).
 */
function uniqueByAsset(owners) {
    const byAsset = new Map();
    for (const owner of owners) {
        const current = byAsset.get(Number(owner.active_id_fk));
        if (!current || (Number(owner.is_primary) === 1 && Number(current.is_primary) !== 1)) byAsset.set(Number(owner.active_id_fk), owner);
    }
    return [...byAsset.values()];
}

/** Candidato da resposta: o ativo, se está na auditoria e o identificador como está cadastrado. */
const toCandidate = (owner, asset, inAudit) => ({
    in_audit: inAudit,
    asset,
    identifier: { identifier_type: owner.identifier_type, identifier_value: owner.identifier_value },
});

module.exports = { normalizeIdentifyRead, uniqueByAsset, toCandidate };
