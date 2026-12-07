/**
 * @fileoverview Quem assina a mudança no histórico do ativo GAPP (MySQL).
 *
 * Os triggers de `gapp_active`, `gapp_movimentation`, `gapp_active_identifiers`
 * e `gapp_asset_term` gravam em `gapp_active_history` lendo as variáveis de
 * sessão `@gapp_actor_user_id` (_user.id), `@gapp_change_source` e
 * `@gapp_ref_id`. Sem elas o evento nasce com `DIRECT_DATABASE` e ator nulo.
 * `@gapp_reason` (motivo da desativação) entra no evento do ativo quando
 * `status_active` vai de 1 para 0.
 * DDL: gapp-movimentacao-v2.sql e gapp-desativacao-motivo.sql (fora do repo).
 *
 * Mesmo cuidado do `infra/sqlserver/session-context`: a variável pertence à
 * CONEXÃO, então carimbo e operação vão na mesma conexão (`getConnection`, não
 * `pool.query`), e a limpeza é explícita — a conexão volta ao pool com o que
 * tiver, e o próximo usuário herdaria o autor errado. ROLLBACK não limpa.
 *
 * O autor vem do request via AsyncLocalStorage (`gappAuditActor`), para os
 * repositórios não precisarem receber o usuário em cada método.
 *
 * @module infra/mysql/gapp-audit-context
 */

const { AsyncLocalStorage } = require('node:async_hooks');
const { poolGlobal } = require('../../config/mysql');

const GAPP_CHANGE_SOURCE = Object.freeze({
    ASSET_FORM: 'ASSET_FORM',
    MOVEMENT: 'MOVEMENT',
    IDENTIFIER: 'IDENTIFIER',
    ASSET_TERM: 'ASSET_TERM',
    AUDIT: 'AUDIT',
});

const storage = new AsyncLocalStorage();

/**
 * Middleware de rota: guarda o autor (`req.user.id`) e a origem para o resto
 * do request. Vai depois do `authMiddleware`.
 * @param {string} source - um de `GAPP_CHANGE_SOURCE`
 */
function gappAuditActor(source) {
    return (req, res, next) => storage.run({ actorUserId: req.user?.id ?? null, source }, next);
}

/** Autor do request atual (ou vazio fora de um request carimbado). */
function currentActor() {
    return storage.getStore() ?? { actorUserId: null, source: null };
}

/**
 * Carimba a conexão. `overrides` troca a origem, informa o registro de
 * referência (ex.: a movimentação que alterou o ativo) ou o motivo da
 * desativação (`reason`).
 */
async function stampConnection(conn, overrides = {}) {
    const { actorUserId, source } = { ...currentActor(), ...overrides };
    await conn.query('SET @gapp_actor_user_id = ?, @gapp_change_source = ?, @gapp_ref_id = ?, @gapp_reason = ?',
        [actorUserId ?? null, source ?? null, overrides.refId ?? null, overrides.reason ?? null]);
}

/** Limpa o carimbo. Nunca lança: a falha aqui não pode esconder o erro real. */
async function clearConnection(conn) {
    try {
        await conn.query('SET @gapp_actor_user_id = NULL, @gapp_change_source = NULL, @gapp_ref_id = NULL, @gapp_reason = NULL');
    } catch {
        // conexão quebrada: o pool descarta
    }
}

/** Uma escrita avulsa (sem transação) carimbada. Mesmo retorno de `pool.query`. */
async function auditedQuery(sql, params = [], overrides = {}) {
    const conn = await poolGlobal.getConnection();
    try {
        await stampConnection(conn, overrides);
        return await conn.query(sql, params);
    } finally {
        await clearConnection(conn);
        conn.release();
    }
}

module.exports = { GAPP_CHANGE_SOURCE, gappAuditActor, currentActor, stampConnection, clearConnection, auditedQuery };
