/**
 * @fileoverview SQL da fila de e-mail (`mail_queue`). DDL: `mail-queue.sql`.
 *
 * Datas saem como texto (`DATE_FORMAT`) e prazos são calculados no MySQL
 * (`NOW()`, `INTERVAL`): nenhuma conversão de fuso no Node.
 *
 * @module modules/global/repositories/mysql/mail-queue.queries
 */

const DT = (column) => `DATE_FORMAT(${column}, '%Y-%m-%dT%H:%i:%s') AS ${column}`;

/** Lista: sem corpo (pode ser grande). */
const SUMMARY_COLUMNS = `
    id, source, account_id, from_address, from_name, requested_by, requested_by_name, to_addresses, cc_addresses, bcc_addresses,
    subject, attachments, status, attempts, max_attempts, message, error_code,
    redirected_to, sent_copy, reply_inbox_id, ${DT('next_attempt_at')}, ${DT('created_at')}, ${DT('sent_at')}, ${DT('finished_at')},
    ${DT('replied_at')}, ${DT('bounced_at')}`;

/** Detalhe e worker: tudo. */
const FULL_COLUMNS = `
    ${SUMMARY_COLUMNS}, reply_to, body_html, body_text, signature, in_reply_to, reply_references, error_detail,
    smtp_message_id, smtp_response, accepted, rejected, ${DT('started_at')}`;

const SQL_INSERT = `
    INSERT INTO mail_queue
        (source, account_id, from_address, from_name, requested_by, requested_by_name, to_addresses, cc_addresses,
         bcc_addresses, reply_to, subject, body_html, body_text, attachments, signature,
         reply_inbox_id, in_reply_to, reply_references, status, max_attempts, message)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?)`;

const SQL_COUNT_USER_LAST_HOUR = `
    SELECT COUNT(*) AS total FROM mail_queue
     WHERE requested_by = ? AND created_at >= NOW() - INTERVAL 1 HOUR AND status <> 'cancelled'`;

const SQL_FIND = `SELECT ${FULL_COLUMNS} FROM mail_queue WHERE id = ?`;

/** Destinatários dos envios recentes de UMA pessoa (sugestão no "Para"). */
const SQL_RECENT_RECIPIENTS = `
    SELECT to_addresses, cc_addresses, bcc_addresses FROM mail_queue
     WHERE requested_by = ? AND status <> 'cancelled'
     ORDER BY id DESC LIMIT ?`;

const SQL_LIST_ALL = `SELECT ${SUMMARY_COLUMNS} FROM mail_queue ORDER BY id DESC LIMIT ?`;
const SQL_LIST_ALL_BY_STATUS = `SELECT ${SUMMARY_COLUMNS} FROM mail_queue WHERE status = ? ORDER BY id DESC LIMIT ?`;
const SQL_LIST_USER = `SELECT ${SUMMARY_COLUMNS} FROM mail_queue WHERE requested_by = ? ORDER BY id DESC LIMIT ?`;
const SQL_LIST_USER_BY_STATUS = `
    SELECT ${SUMMARY_COLUMNS} FROM mail_queue WHERE requested_by = ? AND status = ? ORDER BY id DESC LIMIT ?`;

/** Só sai da fila o que ainda não começou — inclusive o que espera nova tentativa. */
const SQL_CANCEL = `
    UPDATE mail_queue SET status = 'cancelled', message = ?, finished_at = NOW()
     WHERE id = ? AND status = 'queued'`;

// ─── worker ──────────────────────────────────────────────────────────────────

/**
 * Só roda com a trava da fila: como o envio também só acontece com a trava,
 * todo `sending` visto aqui é de um worker que morreu no meio.
 */
const SQL_INTERRUPT_SENDING = `
    UPDATE mail_queue SET status = 'interrupted', message = ?, finished_at = NOW()
     WHERE status = 'sending'`;

const SQL_SENT_LAST_HOUR = `
    SELECT COUNT(*) AS total FROM mail_queue WHERE sent_at >= NOW() - INTERVAL 1 HOUR`;

/**
 * Caixa de colaborador fora do ar (senha recusada, desativada) segura os
 * e-mails dela na fila — os das outras caixas seguem.
 */
const SQL_NEXT_DUE = `
    SELECT q.id FROM mail_queue q
      LEFT JOIN mail_accounts a ON a.id = q.account_id
     WHERE q.status = 'queued' AND q.next_attempt_at <= NOW()
       AND (q.account_id IS NULL OR a.status = 'active')
     ORDER BY q.next_attempt_at, q.id LIMIT 1`;

const SQL_CLAIM = `
    UPDATE mail_queue
       SET status = 'sending', attempts = attempts + 1, message = ?, started_at = NOW()
     WHERE id = ? AND status = 'queued' AND next_attempt_at <= NOW()`;

const SQL_MARK_SENT = `
    UPDATE mail_queue
       SET status = 'sent', message = ?, smtp_message_id = ?, smtp_response = ?, accepted = ?, rejected = ?,
           redirected_to = ?, error_code = NULL, error_detail = NULL, sent_at = NOW(), finished_at = NOW()
     WHERE id = ? AND status = 'sending'`;

const SQL_SCHEDULE_RETRY = `
    UPDATE mail_queue
       SET status = 'queued', message = ?, error_code = ?, error_detail = ?,
           next_attempt_at = NOW() + INTERVAL ? MINUTE
     WHERE id = ? AND status = 'sending'`;

const SQL_MARK_FAILED = `
    UPDATE mail_queue
       SET status = 'failed', message = ?, error_code = ?, error_detail = ?, finished_at = NOW()
     WHERE id = ? AND status = 'sending'`;

/**
 * Senha da caixa recusada: o e-mail volta para a fila SEM gastar tentativa e
 * fica parado até a TI corrigir (o `SQL_NEXT_DUE` pula a caixa).
 */
const SQL_HOLD = `
    UPDATE mail_queue
       SET status = 'queued', attempts = GREATEST(attempts - 1, 0), message = ?, error_code = ?, error_detail = ?,
           next_attempt_at = NOW() + INTERVAL ? MINUTE
     WHERE id = ? AND status = 'sending'`;

/** Aviso nos que esperam pela mesma caixa. */
const SQL_NOTE_HELD = `
    UPDATE mail_queue SET message = ?, error_code = ?
     WHERE account_id = ? AND status = 'queued'`;

/** Caixa corrigida: os parados voltam a dizer "Na fila." */
const SQL_RELEASE_HELD = `
    UPDATE mail_queue SET message = 'Na fila.', error_code = NULL
     WHERE account_id = ? AND status = 'queued' AND error_code IN ('MAIL_ACCOUNT_INVALID', 'MAIL_ACCOUNT_DISABLED')`;

const SQL_SET_SENT_COPY = `UPDATE mail_queue SET sent_copy = ?, message = ? WHERE id = ?`;

module.exports = {
    SQL_INSERT,
    SQL_COUNT_USER_LAST_HOUR,
    SQL_FIND,
    SQL_RECENT_RECIPIENTS,
    SQL_LIST_ALL,
    SQL_LIST_ALL_BY_STATUS,
    SQL_LIST_USER,
    SQL_LIST_USER_BY_STATUS,
    SQL_CANCEL,
    SQL_INTERRUPT_SENDING,
    SQL_SENT_LAST_HOUR,
    SQL_NEXT_DUE,
    SQL_CLAIM,
    SQL_MARK_SENT,
    SQL_SCHEDULE_RETRY,
    SQL_MARK_FAILED,
    SQL_HOLD,
    SQL_NOTE_HELD,
    SQL_RELEASE_HELD,
    SQL_SET_SENT_COPY,
};
