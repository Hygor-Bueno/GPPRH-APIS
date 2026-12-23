'use strict';

/**
 * @fileoverview Adapter MySQL das caixas de e-mail por colaborador (Fase 5).
 * DDL: `repositories/mysql/mail-accounts.sql` e `mail-system-account.sql`.
 *
 * A senha entra e sai daqui só CIFRADA (`password_enc`); quem cifra/decifra é
 * o `MailCredentialsCipher`. Só `findSecret` lê a coluna.
 *
 * @module modules/global/infrastructure/mail/mysql-mail-account.repository
 */

const { poolGlobal } = require('../../../../config/mysql');
const { AppError } = require('../../../../errors/app.error');
const Q = require('../../repositories/mysql/mail-accounts.queries');

async function query(sql, params = [], conn = poolGlobal) {
    try {
        const [result] = await conn.query(sql, params);
        return result;
    } catch (error) {
        if (error?.code === 'ER_DUP_ENTRY' && String(error.message).includes('uq_mail_accounts_system')) {
            throw new AppError('Outra pessoa escolheu a caixa do sistema agora mesmo. Atualize a tela.', 409, { code: 'MAIL_ACCOUNT_SYSTEM_CONFLICT' });
        }
        if (error?.code === 'ER_DUP_ENTRY') {
            throw new AppError('Já existe uma caixa cadastrada com este endereço.', 409, { code: 'MAIL_ACCOUNT_DUPLICATE' });
        }
        throw new AppError('Erro ao acessar as caixas de e-mail.', 500, { code: 'MAIL_ACCOUNTS_DB_ERROR', details: error.message });
    }
}

const bool = (v) => Boolean(Number(v));
const cut = (value, max) => (value === null || value === undefined || value === '' ? null : String(value).slice(0, max));

function mapAccount(row) {
    if (!row) return null;
    return {
        ...row,
        id: Number(row.id),
        shared: bool(row.shared),
        is_system: bool(row.is_system),
        save_to_sent: bool(row.save_to_sent),
        has_password: bool(row.has_password),
        ...(row.user_count !== undefined ? { user_count: Number(row.user_count) } : {}),
    };
}

/** Desfaz a transação de `setSystem` sem virar erro de banco. */
const NOT_ACTIVE = new Error('caixa não ativa');

/** Roda `work` numa transação: a mudança e o registro dela entram juntos, ou nenhum. */
async function transaction(work) {
    const conn = await poolGlobal.getConnection();
    try {
        await conn.beginTransaction();
        const result = await work(conn);
        await conn.commit();
        return result;
    } catch (error) {
        await conn.rollback().catch(() => {});
        throw error;
    } finally {
        conn.release();
    }
}

/** @param {'created'|'password_changed'|'linked'|'unlinked'|'system_set'} action */
const recordEvent = (conn, accountId, action, userId, actorId) => query(Q.SQL_INSERT_EVENT, [accountId, action, userId, actorId], conn);

class MysqlMailAccountRepository {
    async list() {
        return (await query(Q.SQL_LIST)).map(mapAccount);
    }

    async findById(id) {
        const [row] = await query(Q.SQL_FIND, [id]);
        return mapAccount(row);
    }

    /** Com `password_enc` — só para o worker e o teste de conexão. */
    async findSecret(id) {
        const [row] = await query(Q.SQL_FIND_SECRET, [id]);
        return mapAccount(row);
    }

    async existsAddress(address) {
        return (await query(Q.SQL_FIND_BY_ADDRESS, [address])).length > 0;
    }

    /** @returns {Promise<number>} */
    async create({ address, displayName, shared, phone, passwordEnc, saveToSent, userId }) {
        return transaction(async (conn) => {
            const result = await query(Q.SQL_INSERT, [
                address, cut(displayName, 100), shared ? 1 : 0, cut(phone, 30), passwordEnc, saveToSent ? 1 : 0, userId, userId,
            ], conn);
            const id = Number(result.insertId);
            await recordEvent(conn, id, 'created', null, userId);
            return id;
        });
    }

    async update(id, { displayName, shared, phone, saveToSent, userId }) {
        await query(Q.SQL_UPDATE, [cut(displayName, 100), shared ? 1 : 0, cut(phone, 30), saveToSent ? 1 : 0, userId, id]);
    }

    /** @returns {Promise<boolean>} false = caixa desativada (ative antes) */
    async setPassword(id, passwordEnc, userId) {
        return transaction(async (conn) => {
            const changed = (await query(Q.SQL_SET_PASSWORD, [passwordEnc, userId, id], conn)).affectedRows > 0;
            if (changed) await recordEvent(conn, id, 'password_changed', null, userId);
            return changed;
        });
    }

    async setStatus(id, status, message, userId) {
        await query(Q.SQL_SET_STATUS, [status, cut(message, 500), userId, id]);
    }

    /** @returns {Promise<boolean>} true = acabou de marcar (não estava marcada) */
    async markInvalid(id, message) {
        return (await query(Q.SQL_MARK_INVALID, [cut(message, 500), id])).affectedRows > 0;
    }

    async markVerified(id, sentFolder = null) {
        await query(Q.SQL_MARK_VERIFIED, [cut(sentFolder, 150), id]);
    }

    async markUsed(id, sentFolder = null) {
        await query(Q.SQL_MARK_USED, [cut(sentFolder, 150), id]);
    }

    /** Caixas para o `mail-receiver` ler. @returns {Promise<Array<{id: number, address: string, ownerId: number}>>} */
    async listReceivable() {
        return (await query(Q.SQL_LIST_RECEIVABLE)).map((row) => ({
            id: Number(row.id), address: String(row.address), ownerId: Number(row.owner_id),
        }));
    }

    /** @returns {Promise<{id: number, ownerId: number|null}|null>} `ownerId` null = ninguém ligado */
    async findOwnedByAddress(address) {
        const [row] = await query(Q.SQL_FIND_OWNED_BY_ADDRESS, [address]);
        return row ? { id: Number(row.id), ownerId: row.owner_id === null ? null : Number(row.owner_id) } : null;
    }

    /** A caixa do sistema (sem a senha); null = nenhuma marcada, vale o .env. */
    async findSystem() {
        const [row] = await query(Q.SQL_FIND_SYSTEM);
        if (!row) return null;
        return { ...mapAccount(row), ownerId: row.owner_id === null ? null : Number(row.owner_id) };
    }

    /** @returns {Promise<boolean>} false = a caixa deixou de estar ativa; nada mudou */
    async setSystem(id, userId) {
        return transaction(async (conn) => {
            await query(Q.SQL_CLEAR_SYSTEM, [], conn);
            if (!(await query(Q.SQL_SET_SYSTEM, [userId, id], conn)).affectedRows) throw NOT_ACTIVE;
            await recordEvent(conn, id, 'system_set', null, userId);
            return true;
        }).catch((error) => {
            if (error === NOT_ACTIVE) return false;
            throw error;
        });
    }

    // ─── vínculos ────────────────────────────────────────────────────────────

    async listUsers(accountId) {
        return (await query(Q.SQL_LIST_USERS, [accountId])).map((row) => ({
            ...row,
            user_id: Number(row.user_id),
            is_default: bool(row.is_default),
            user_active: Number(row.user_status) === 1,
        }));
    }

    async findLink(accountId, userId) {
        const [row] = await query(Q.SQL_FIND_LINK, [accountId, userId]);
        return row ? { ...row, account_id: Number(row.account_id), user_id: Number(row.user_id), is_default: bool(row.is_default) } : null;
    }

    /** Grava o vínculo; marcar como padrão desmarca as outras caixas da pessoa (mesma transação). */
    async upsertLink(accountId, userId, { isDefault, jobTitle, phone }, createdBy) {
        await transaction(async (conn) => {
            if (isDefault) await query(Q.SQL_CLEAR_OTHER_DEFAULTS, [userId, accountId], conn);
            const existing = await query(Q.SQL_FIND_LINK, [accountId, userId], conn);
            await query(Q.SQL_UPSERT_LINK, [accountId, userId, isDefault ? 1 : 0, cut(jobTitle, 100), cut(phone, 30), createdBy], conn);
            // Editar cargo ou ramal não é acesso novo.
            if (!existing.length) await recordEvent(conn, accountId, 'linked', userId, createdBy);
        });
    }

    async deleteLink(accountId, userId, actorId) {
        return transaction(async (conn) => {
            const removed = (await query(Q.SQL_DELETE_LINK, [accountId, userId], conn)).affectedRows > 0;
            if (removed) await recordEvent(conn, accountId, 'unlinked', userId, actorId);
            return removed;
        });
    }

    async sendersForUser(userId) {
        return (await query(Q.SQL_SENDERS_FOR_USER, [userId])).map((row) => ({
            ...row,
            id: Number(row.id),
            shared: bool(row.shared),
            is_default: bool(row.is_default),
        }));
    }

    async findUser(userId) {
        const [row] = await query(Q.SQL_FIND_USER, [userId]);
        if (!row) return null;
        const text = (v) => (v === null || v === undefined || String(v).trim() === '' ? null : String(v).trim());
        return {
            id: Number(row.id), name: row.name, login: row.login, active: Number(row.status) === 1,
            registration: text(row.registration), branch_code: text(row.branch_code), table_protheus: text(row.table_protheus),
        };
    }

    async searchUsers(term) {
        const like = `%${String(term).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
        return (await query(Q.SQL_SEARCH_USERS, [like, like])).map((row) => ({ id: Number(row.id), name: row.name, login: row.login }));
    }
}

module.exports = { MysqlMailAccountRepository };
