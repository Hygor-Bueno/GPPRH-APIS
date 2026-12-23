'use strict';

/**
 * @fileoverview Adapter MySQL do recebimento (`mail_inbox`, `mail_inbox_state`)
 * e das marcas que ele deixa na `mail_queue` (respondido, devolvido).
 * DDL: `repositories/mysql/mail-inbox.sql` e `mail-accounts-inbox.sql`.
 *
 * @module modules/global/infrastructure/mail/mysql-mail-inbox.repository
 */

const { poolGlobal } = require('../../../../config/mysql');
const { AppError } = require('../../../../errors/app.error');
const Q = require('../../repositories/mysql/mail-inbox.queries');

/**
 * Fuso das datas gravadas. O banco trabalha no horário local (as colunas da
 * fila usam `NOW()`), e o Node no container pode estar em UTC: a data do
 * IMAP é convertida aqui para o mesmo relógio, em texto, sem depender do fuso
 * do processo.
 */
const DB_TIME_ZONE = 'America/Sao_Paulo';

const dbClock = new Intl.DateTimeFormat('sv-SE', {
    timeZone: DB_TIME_ZONE,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hourCycle: 'h23',
});

/** Date → "2026-12-09 14:32:10" no horário do banco. Inválida → null. */
function toDbDateTime(date) {
    if (!(date instanceof Date) || Number.isNaN(date.getTime())) return null;
    return dbClock.format(date).replace('T', ' ');
}

async function query(sql, params = []) {
    try {
        const [result] = await poolGlobal.query(sql, params);
        return result;
    } catch (error) {
        throw new AppError('Erro ao acessar os e-mails recebidos.', 500, { code: 'MAIL_INBOX_DB_ERROR', details: error.message });
    }
}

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
        account_id: row.account_id == null ? null : Number(row.account_id),
        ...(row.viewer_linked !== undefined ? { viewer_linked: Boolean(Number(row.viewer_linked)) } : {}),
        ...(row.viewer_requested !== undefined ? { viewer_requested: Boolean(Number(row.viewer_requested)) } : {}),
        related_mail_id: row.related_mail_id == null ? null : Number(row.related_mail_id),
        related_requested_by: row.related_requested_by == null ? null : Number(row.related_requested_by),
        to_addresses: parseJson(row.to_addresses, []),
        cc_addresses: parseJson(row.cc_addresses, []),
        attachments: parseJson(row.attachments, []),
        bounce: parseJson(row.bounce, null),
        ...(row.thread_ids !== undefined ? { thread_ids: parseJson(row.thread_ids, []) } : {}),
        truncated: Boolean(Number(row.truncated)),
        size: Number(row.size ?? 0),
    };
}

const cut = (value, max) => (value === null || value === undefined ? null : String(value).slice(0, max));
const jsonOrNull = (value) => {
    if (value == null) return null;
    if (Array.isArray(value) && !value.length) return null;
    return JSON.stringify(value);
};

class MysqlMailInboxRepository {
    // ─── tela ────────────────────────────────────────────────────────────────

    /**
     * @param {{userId: number, manageAll?: boolean, kind?: string|null, linkedOnly?: boolean, limit: number}} filter
     *   `manageAll` = vê toda a caixa do SISTEMA. Caixa de colaborador é sempre
     *   só de quem está ligado a ela.
     */
    async list({ userId, manageAll = false, kind = null, linkedOnly = false, limit }) {
        const params = [];
        if (kind) params.push(kind);
        if (!manageAll) params.push(userId);
        params.push(userId, userId, limit);
        const rows = await query(Q.buildListSql({ kind, linkedOnly, manageAll }), params);
        return rows.map(mapRow);
    }

    /**
     * @param {number} id
     * @param {number} userId quem pergunta: preenche `viewer_linked` (está ligado
     *   à caixa da mensagem?) e `viewer_requested` (é resposta a envio dele pelo
     *   sistema?), que `canSeeInbox` usa
     */
    async findById(id, userId) {
        const rows = await query(Q.SQL_FIND, [userId, userId, id]);
        return mapRow(rows[0]);
    }

    /** Mensagens ligadas a um envio (resposta, devolução, resposta automática). */
    async listForMail(mailId, userId) {
        const rows = await query(Q.SQL_LIST_FOR_MAIL, [mailId, userId, userId]);
        return rows.map((row) => ({ ...row, id: Number(row.id) }));
    }

    // ─── worker ──────────────────────────────────────────────────────────────

    /** @returns {Promise<{uidValidity: string, lastUid: number}|null>} UIDVALIDITY como texto (cabe em BIGINT, compara com o do IMAP) */
    async getState(mailbox) {
        const rows = await query(Q.SQL_GET_STATE, [mailbox]);
        if (!rows[0]) return null;
        return { uidValidity: String(rows[0].uid_validity), lastUid: Number(rows[0].last_uid) };
    }

    async saveState(mailbox, { uidValidity, lastUid, error = null }) {
        await query(Q.SQL_SAVE_STATE, [mailbox, String(uidValidity), lastUid, cut(error, 500)]);
    }

    async noteRun(mailbox, error = null) {
        await query(Q.SQL_NOTE_RUN, [cut(error, 500), mailbox]);
    }

    /** A mensagem já foi copiada? Evita baixar de novo e deixar anexo repetido no `_files`. */
    async exists(mailbox, uidValidity, uid) {
        return (await query(Q.SQL_EXISTS, [mailbox, String(uidValidity), uid])).length > 0;
    }

    /** @returns {Promise<number>} quantas mensagens passaram para a caixa */
    async assignMailbox(mailbox, accountId) {
        return Number((await query(Q.SQL_ASSIGN_MAILBOX, [accountId, mailbox])).affectedRows);
    }

    /**
     * @returns {Promise<number|null>} id criado; null se a mensagem já estava gravada
     */
    async insert(row) {
        const result = await query(Q.SQL_INSERT, [
            row.accountId ?? null, cut(row.mailbox, 100), String(row.uidValidity), row.uid,
            cut(row.messageId, 255), cut(row.inReplyTo, 255), jsonOrNull(row.threadIds),
            row.kind, row.relatedMailId ?? null,
            cut(row.fromAddress, 254), cut(row.fromName, 200),
            jsonOrNull(row.to), jsonOrNull(row.cc), cut(row.replyTo, 254),
            cut(row.subject ?? '', 500), toDbDateTime(row.sentAt), toDbDateTime(row.receivedAt) ?? toDbDateTime(new Date()),
            Math.max(0, Math.floor(Number(row.size) || 0)), row.truncated ? 1 : 0,
            row.text ?? null, row.html ?? null,
            jsonOrNull(row.attachments), jsonOrNull(row.bounce), cut(row.parseError, 500),
        ]);
        return Number(result.affectedRows) === 1 ? Number(result.insertId) : null;
    }

    /**
     * O envio nosso com um destes Message-IDs (o primeiro da lista que bater
     * ganha — ela vem do mais provável para o menos).
     *
     * @param {string[]} messageIds no formato "<x@y>"
     * @returns {Promise<{id: number, requestedBy: number, status: string}|null>}
     */
    async findRelatedMail(messageIds) {
        if (!messageIds.length) return null;
        const rows = await query(Q.buildFindRelatedSql(messageIds.length), messageIds);
        if (!rows.length) return null;
        const byId = new Map(rows.map((r) => [r.smtp_message_id, r]));
        const hit = messageIds.map((id) => byId.get(id)).find(Boolean) ?? rows[0];
        return { id: Number(hit.id), requestedBy: Number(hit.requested_by), status: hit.status };
    }

    async markReplied(mailId, receivedAt) {
        await query(Q.SQL_MARK_REPLIED, [toDbDateTime(receivedAt) ?? toDbDateTime(new Date()), mailId]);
    }

    /** @returns {Promise<boolean>} true se o envio passou a `bounced` */
    async markBounced(mailId, message) {
        const result = await query(Q.SQL_MARK_BOUNCED, [cut(message, 500), mailId]);
        return Number(result.affectedRows) === 1;
    }
}

module.exports = { MysqlMailInboxRepository, toDbDateTime, DB_TIME_ZONE };
