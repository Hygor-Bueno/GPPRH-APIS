'use strict';

/**
 * @fileoverview Adapter MySQL da fila de e-mail (`mail_queue`, banco global).
 * DDL: `repositories/mysql/mail-queue.sql`.
 *
 * Nenhuma mensagem crua do MySQL sai daqui: o `AppError` leva o detalhe e o
 * `error.middleware` decide o que a tela vê.
 *
 * @module modules/global/infrastructure/mail/mysql-mail-queue.repository
 */

const { poolGlobal } = require('../../../../config/mysql');
const { AppError } = require('../../../../errors/app.error');
const Q = require('../../repositories/mysql/mail-queue.queries');

async function query(sql, params = []) {
    try {
        const [result] = await poolGlobal.query(sql, params);
        return result;
    } catch (error) {
        throw new AppError('Erro ao acessar a fila de e-mail.', 500, { code: 'MAIL_QUEUE_DB_ERROR', details: error.message });
    }
}

/** Colunas JSON chegam como objeto (mysql2) ou texto, conforme a versão do servidor. */
function parseJson(value, fallback) {
    if (value === null || value === undefined) return fallback;
    if (typeof value !== 'string') return value;
    try { return JSON.parse(value); } catch { return fallback; }
}

function mapRow(row) {
    if (!row) return null;
    return {
        ...row,
        id: Number(row.id),
        requested_by: Number(row.requested_by),
        account_id: row.account_id == null ? null : Number(row.account_id),
        reply_inbox_id: row.reply_inbox_id == null ? null : Number(row.reply_inbox_id),
        to_addresses: parseJson(row.to_addresses, []),
        cc_addresses: parseJson(row.cc_addresses, []),
        bcc_addresses: parseJson(row.bcc_addresses, []),
        attachments: parseJson(row.attachments, []),
        ...(row.signature !== undefined ? { signature: parseJson(row.signature, null) } : {}),
        ...(row.accepted !== undefined ? { accepted: parseJson(row.accepted, []) } : {}),
        ...(row.rejected !== undefined ? { rejected: parseJson(row.rejected, []) } : {}),
    };
}

const cut = (value, max) => (value === null || value === undefined ? null : String(value).slice(0, max));
const jsonOrNull = (list) => (Array.isArray(list) && list.length ? JSON.stringify(list) : null);

class MysqlMailQueueRepository {
    /** @returns {Promise<number>} id criado */
    async create(row) {
        const result = await query(Q.SQL_INSERT, [
            row.source, row.accountId ?? null, cut(row.fromAddress, 254), cut(row.fromName, 200),
            row.requestedBy, cut(row.requestedByName, 150),
            JSON.stringify(row.to), jsonOrNull(row.cc), jsonOrNull(row.bcc), row.replyTo || null,
            row.subject, row.html || null, row.text || null, jsonOrNull(row.attachments),
            row.signature ? JSON.stringify(row.signature) : null,
            row.replyInboxId ?? null, cut(row.inReplyTo, 255), row.references?.length ? row.references.join(' ') : null,
            row.maxAttempts, cut(row.message, 500),
        ]);
        return Number(result.insertId);
    }

    async countUserLastHour(userId) {
        const [row] = await query(Q.SQL_COUNT_USER_LAST_HOUR, [userId]);
        return Number(row?.total || 0);
    }

    async recentRecipients(userId, limit) {
        const rows = await query(Q.SQL_RECENT_RECIPIENTS, [userId, limit]);
        return rows.map((row) => ({
            to: parseJson(row.to_addresses, []),
            cc: parseJson(row.cc_addresses, []),
            bcc: parseJson(row.bcc_addresses, []),
        }));
    }

    async findById(id) {
        const [row] = await query(Q.SQL_FIND, [id]);
        return mapRow(row);
    }

    /** @param {{userId?: number|null, status?: string|null, limit: number}} filter */
    async list({ userId = null, status = null, limit }) {
        let rows;
        if (userId === null) {
            rows = status ? await query(Q.SQL_LIST_ALL_BY_STATUS, [status, limit]) : await query(Q.SQL_LIST_ALL, [limit]);
        } else {
            rows = status
                ? await query(Q.SQL_LIST_USER_BY_STATUS, [userId, status, limit])
                : await query(Q.SQL_LIST_USER, [userId, limit]);
        }
        return rows.map(mapRow);
    }

    async cancel(id, message) {
        return (await query(Q.SQL_CANCEL, [cut(message, 500), id])).affectedRows > 0;
    }

    // ─── worker ──────────────────────────────────────────────────────────────

    async interruptSending(message) {
        return (await query(Q.SQL_INTERRUPT_SENDING, [cut(message, 500)])).affectedRows;
    }

    async sentLastHour() {
        const [row] = await query(Q.SQL_SENT_LAST_HOUR);
        return Number(row?.total || 0);
    }

    /** @returns {Promise<number|null>} */
    async nextDueId() {
        const [row] = await query(Q.SQL_NEXT_DUE);
        return row ? Number(row.id) : null;
    }

    async claim(id, message) {
        return (await query(Q.SQL_CLAIM, [cut(message, 500), id])).affectedRows > 0;
    }

    async markSent(id, { message, messageId, response, accepted, rejected, redirectedTo }) {
        await query(Q.SQL_MARK_SENT, [
            cut(message, 500), cut(messageId, 255), cut(response, 500),
            JSON.stringify(accepted || []), JSON.stringify(rejected || []), redirectedTo || null, id,
        ]);
    }

    async scheduleRetry(id, { message, errorCode, errorDetail, delayMinutes }) {
        await query(Q.SQL_SCHEDULE_RETRY, [cut(message, 500), cut(errorCode, 50), cut(errorDetail, 1000), delayMinutes, id]);
    }

    async markFailed(id, { message, errorCode, errorDetail }) {
        await query(Q.SQL_MARK_FAILED, [cut(message, 500), cut(errorCode, 50), cut(errorDetail, 1000), id]);
    }

    /** Volta para a fila sem gastar tentativa (caixa com senha recusada). */
    async hold(id, { message, errorCode, errorDetail, delayMinutes = 0 }) {
        await query(Q.SQL_HOLD, [cut(message, 500), cut(errorCode, 50), cut(errorDetail, 1000), delayMinutes, id]);
    }

    async noteHeld(accountId, { message, errorCode }) {
        await query(Q.SQL_NOTE_HELD, [cut(message, 500), cut(errorCode, 50), accountId, accountId]);
    }

    async releaseHeld(accountId) {
        return (await query(Q.SQL_RELEASE_HELD, [accountId, accountId])).affectedRows;
    }

    /** @param {'saved'|'failed'|'skipped'} status */
    async setSentCopy(id, status, message) {
        await query(Q.SQL_SET_SENT_COPY, [status, cut(message, 500), id]);
    }
}

module.exports = { MysqlMailQueueRepository };
