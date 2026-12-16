/**
 * @fileoverview Identificador principal do ativo GAPP — de qualquer tipo.
 *
 * - O ativo tem no máximo um principal. O marcado no cadastro vira o principal;
 *   sem marcação, o primeiro identificador cadastrado (inclusive num ativo
 *   antigo que ainda não tem principal).
 * - Saindo o principal, assume o identificador mais antigo que restar.
 * - A obrigatoriedade (pelo menos um identificador, de qualquer tipo, fora
 *   veículo) fica em `identifier-required.rules`.
 *
 * Até 16/12/2026 o principal tinha de ser de um tipo marcado como principal
 * (número de série); a regra e o campo `can_be_primary` saíram.
 *
 * @module modules/global/domain/gapp/active-identifier/identifier-primary.rules
 */

const isPrimary = row => Number(row?.is_primary) === 1;

/** Ordem de cadastro (o mais antigo primeiro), independente da ordem da consulta. */
const time = value => (value ? new Date(value).getTime() || 0 : 0);
const byAge = (a, b) => time(a.created_at) - time(b.created_at) || Number(a.identifier_id) - Number(b.identifier_id);

/** Identificador mais antigo da lista (quem assume o principal), ou `null`. */
function oldestIdentifier(rows) {
    return [...rows].sort(byAge)[0] ?? null;
}

/** O ativo já tem principal? */
const hasPrimary = rows => rows.some(isPrimary);

/**
 * Lista do cadastro do ativo novo: qual item vira o principal (índice) — o
 * marcado, senão o primeiro; -1 com a lista vazia.
 * @param {{ isPrimary: boolean }[]} items
 */
function newAssetPrimaryIndex(items) {
    const marked = items.findIndex(item => item.isPrimary);
    return marked >= 0 ? marked : (items.length ? 0 : -1);
}

module.exports = { oldestIdentifier, hasPrimary, newAssetPrimaryIndex };
