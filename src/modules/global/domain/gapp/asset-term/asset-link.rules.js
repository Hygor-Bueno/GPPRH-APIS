/**
 * @fileoverview Vínculo de colaborador com o ativo sem termo ("Aguardando termo").
 *
 * O vínculo pendente é uma linha de `gapp_asset_term` sem documento
 * (`file_id_fk` NULL, `status_term = 1`). "Atribuir termo" anexa o documento
 * na mesma linha; remover o pendente apaga a linha (não se inativa — o banco
 * recusa por CHECK). Um colaborador tem no máximo um vínculo ativo por ativo:
 * quem decide é a matrícula (VARCHAR com zeros à esquerda, nunca número).
 *
 * @module modules/global/domain/gapp/asset-term/asset-link.rules
 */

const { AppError } = require('../../../../../errors/app.error');

/** Teto de colaboradores no rascunho do ativo novo. */
const MAX_ASSIGNEES = 20;

const invalid = message => new AppError(message, 400, { code: 'GAPP_TERM_LINK_INVALID' });

/** Aceita o formato da rota (`reponsible_*`) e o do rascunho (`name`/`registration`). */
function normalizeAssignee(data = {}) {
    const name = String(data.reponsible_name ?? data.name ?? '').trim();
    const registration = String(data.reponsible_registration ?? data.registration ?? '').trim();
    if (!name) throw invalid('Informe o nome do colaborador.');
    if (name.length > 100) throw invalid('O nome do colaborador pode ter até 100 caracteres.');
    if (!registration) throw invalid(`Informe a matrícula de ${name}.`);
    if (registration.length > 7) throw invalid(`A matrícula de ${name} pode ter até 7 caracteres.`);
    return { name, registration };
}

/** Rascunho do ativo novo: lista opcional, sem colaborador repetido. */
function normalizeAssigneeList(list) {
    if (list == null) return [];
    if (!Array.isArray(list)) throw invalid("'assignees' deve ser uma lista de colaboradores.");
    if (list.length > MAX_ASSIGNEES) throw invalid(`No máximo ${MAX_ASSIGNEES} colaboradores por ativo no cadastro.`);
    const items = list.map(normalizeAssignee);
    const seen = new Set();
    for (const item of items) {
        if (seen.has(item.registration)) throw invalid(`O colaborador de matrícula ${item.registration} está repetido na lista.`);
        seen.add(item.registration);
    }
    return items;
}

const isPending = term => term != null && term.file_id_fk == null;

/**
 * Recusa vincular quem já está vinculado ao ativo (pendente ou com termo).
 * @param {object[]} activeLinks vínculos ativos do colaborador no ativo
 * @throws {AppError} 409 GAPP_TERM_ALREADY_LINKED
 */
function assertNotLinked(activeLinks, assignee) {
    const current = activeLinks?.[0];
    if (!current) return;
    const how = isPending(current) ? 'já está vinculado, aguardando termo' : `já está vinculado com o termo #${current.asset_term_id}`;
    throw new AppError(`${assignee.name} (matrícula ${assignee.registration}) ${how}.`, 409, { code: 'GAPP_TERM_ALREADY_LINKED' });
}

/**
 * Pendente não se inativa: remove-se o vínculo.
 * @throws {AppError} 409 GAPP_TERM_PENDING_UNLINK
 */
function assertStatusChangeAllowed(term, nextStatus) {
    if (isPending(term) && Number(nextStatus) !== 1) {
        throw new AppError('Vínculo aguardando termo não se inativa: remova o vínculo.', 409, { code: 'GAPP_TERM_PENDING_UNLINK' });
    }
}

/** Campos da linha pendente. */
const pendingRow = (activeId, assignee, userId) => ({
    reponsible_name: assignee.name,
    reponsible_registration: assignee.registration,
    status_term: 1,
    created_by: userId,
    active_id_fk: activeId,
    file_id_fk: null,
    file_name: null,
});

module.exports = {
    MAX_ASSIGNEES,
    normalizeAssignee, normalizeAssigneeList, isPending,
    assertNotLinked, assertStatusChangeAllowed, pendingRow,
};
