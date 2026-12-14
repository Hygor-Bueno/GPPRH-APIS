'use strict';

/**
 * @fileoverview Adapter MySQL das caixas de e-mail por colaborador (Fase 5).
 * DDL: `repositories/mysql/mail-accounts.sql`.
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
        save_to_sent: bool(row.save_to_sent),
        has_password: bool(row.has_password),
        ...(row.user_count !== undefined ? { user_count: Number(row.user_count) } : {}),
    };
}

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
        const result = await query(Q.SQL_INSERT, [
            address, cut(displayName, 100), shared ? 1 : 0, cut(phone, 30), passwordEnc, saveToSent ? 1 : 0, userId, userId,
        ]);
        return Number(result.insertId);
    }

    async update(id, { displayName, shared, phone, saveToSent, userId }) {
        await query(Q.SQL_UPDATE, [cut(displayName, 100), shared ? 1 : 0, cut(phone, 30), saveToSent ? 1 : 0, userId, id]);
    }

    /** @returns {Promise<boolean>} false = caixa desativada (ative antes) */
    async setPassword(id, passwordEnc, userId) {
        return (await query(Q.SQL_SET_PASSWORD, [passwordEnc, userId, id])).affectedRows > 0;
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
        const conn = await poolGlobal.getConnection();
        try {
            await conn.beginTransaction();
            if (isDefault) await query(Q.SQL_CLEAR_OTHER_DEFAULTS, [userId, accountId], conn);
            await query(Q.SQL_UPSERT_LINK, [accountId, userId, isDefault ? 1 : 0, cut(jobTitle, 100), cut(phone, 30), createdBy], conn);
            await conn.commit();
        } catch (error) {
            await conn.rollback().catch(() => {});
            throw error;
        } finally {
            conn.release();
        }
    }

    async deleteLink(accountId, userId) {
        return (await query(Q.SQL_DELETE_LINK, [accountId, userId])).affectedRows > 0;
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
