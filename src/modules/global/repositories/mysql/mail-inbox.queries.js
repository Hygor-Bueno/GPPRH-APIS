/**
 * @fileoverview SQL do recebimento (`mail_inbox`, `mail_inbox_state`) e das
 * marcas que ele deixa na `mail_queue`. DDL: `mail-inbox.sql` e
 * `mail-accounts-inbox.sql` (`account_id`).
 *
 * ─── Quem vê ─────────────────────────────────────────────────────────────────
 * `account_id` NULL = caixa do sistema (regra antiga: MAIL_MANAGE vê tudo, os
 * demais só o que responde a envio seu). Com `account_id`, a mensagem é da caixa
 * de um colaborador e SÓ quem está ligado a ela vê — nem MAIL_MANAGE, nem dono.
 * Exceção: quando a caixa do sistema está também cadastrada em Caixas, a
 * resposta a um envio que saiu PELO SISTEMA continua visível a quem o pediu.
 *
 * Datas saem como texto (`DATE_FORMAT`), como na fila: nenhuma conversão de
 * fuso no Node.
 *
 * @module modules/global/repositories/mysql/mail-inbox.queries
 */

const DT = (column, alias = column) => `DATE_FORMAT(${column}, '%Y-%m-%dT%H:%i:%s') AS ${alias}`;

/** Lista: sem corpo. `q.requested_by` vem junto para a regra de quem vê. */
const SUMMARY_COLUMNS = `
    i.id, i.account_id, a.address AS account_address, a.display_name AS account_name,
    i.kind, i.related_mail_id, i.from_address, i.from_name, i.to_addresses, i.cc_addresses,
    i.subject, i.attachments, i.truncated, i.parse_error, i.bounce, i.size,
    ${DT('i.received_at', 'received_at')}, ${DT('i.sent_at', 'sent_at')},
    q.requested_by AS related_requested_by, q.subject AS related_subject`;

const FULL_COLUMNS = `
    ${SUMMARY_COLUMNS}, i.reply_to, i.message_id, i.in_reply_to, i.thread_ids, i.body_text, i.body_html`;

const FROM = `FROM mail_inbox i
             LEFT JOIN mail_queue q ON q.id = i.related_mail_id
             LEFT JOIN mail_accounts a ON a.id = i.account_id`;

/** A pessoa (`?`) está ligada à caixa em que a mensagem chegou. Falso para a do sistema (NULL não casa). */
const LINKED_TO_ACCOUNT = `EXISTS (
    SELECT 1 FROM mail_account_users l WHERE l.account_id = i.account_id AND l.user_id = ?)`;

/**
 * A pessoa (`?`) pediu, pela caixa do sistema (`q.account_id` NULL), o envio a
 * que esta mensagem responde, e a resposta chegou na própria caixa do sistema
 * (as de colaborador são gravadas como `conta:<id>:<pasta>`).
 */
const ANSWERS_OWN_SYSTEM_MAIL = `COALESCE(
    i.mailbox NOT LIKE 'conta:%' AND q.account_id IS NULL AND q.requested_by = ?, 0)`;

// ─── tela ────────────────────────────────────────────────────────────────────

/**
 * Lista com filtros opcionais. Os parâmetros vão na ordem:
 * [kind?, userId (duas vezes com `manageAll`, três sem), limit].
 */
function buildListSql({ kind, linkedOnly, manageAll }) {
    const where = [];
    if (kind) where.push('i.kind = ?');
    if (linkedOnly) where.push('i.related_mail_id IS NOT NULL');
    // Na caixa do sistema, quem não administra vê só o que se refere a envio SEU.
    const systemMailbox = manageAll ? 'i.account_id IS NULL' : '(i.account_id IS NULL AND q.requested_by = ?)';
    where.push(`(${systemMailbox} OR ${ANSWERS_OWN_SYSTEM_MAIL} OR ${LINKED_TO_ACCOUNT})`);
    return `SELECT ${SUMMARY_COLUMNS} ${FROM}
             WHERE ${where.join(' AND ')}
             ORDER BY i.received_at DESC, i.id DESC LIMIT ?`;
}

/** Parâmetros: [quem pergunta, quem pergunta, id]. */
const SQL_FIND = `
    SELECT ${FULL_COLUMNS}, ${LINKED_TO_ACCOUNT} AS viewer_linked, ${ANSWERS_OWN_SYSTEM_MAIL} AS viewer_requested
      ${FROM} WHERE i.id = ?`;

/**
 * As mensagens ligadas a um envio, para o detalhe dele em "Envios". Quem vê o
 * envio (MAIL_MANAGE vê todos) não vê, por isso, a resposta que chegou na caixa
 * pessoal de outro. Parâmetros: [envio, quem pergunta, quem pergunta].
 */
const SQL_LIST_FOR_MAIL = `
    SELECT i.id, i.kind, i.from_address, i.from_name, i.subject, ${DT('i.received_at', 'received_at')}
      FROM mail_inbox i
      LEFT JOIN mail_queue q ON q.id = i.related_mail_id
     WHERE i.related_mail_id = ? AND (i.account_id IS NULL OR ${ANSWERS_OWN_SYSTEM_MAIL} OR ${LINKED_TO_ACCOUNT})
     ORDER BY i.received_at, i.id`;

// ─── worker ──────────────────────────────────────────────────────────────────

const SQL_GET_STATE = `SELECT mailbox, uid_validity, last_uid FROM mail_inbox_state WHERE mailbox = ?`;

const SQL_SAVE_STATE = `
    INSERT INTO mail_inbox_state (mailbox, uid_validity, last_uid, last_run_at, last_error)
    VALUES (?, ?, ?, NOW(), ?)
    ON DUPLICATE KEY UPDATE uid_validity = VALUES(uid_validity), last_uid = VALUES(last_uid),
                            last_run_at = NOW(), last_error = VALUES(last_error)`;

const SQL_NOTE_RUN = `UPDATE mail_inbox_state SET last_run_at = NOW(), last_error = ? WHERE mailbox = ?`;

/**
 * `INSERT IGNORE` na chave (caixa, UIDVALIDITY, UID): reprocessar a mesma
 * mensagem (worker morto antes de salvar o estado) não duplica.
 */
const SQL_INSERT = `
    INSERT IGNORE INTO mail_inbox
        (account_id, mailbox, uid_validity, uid, message_id, in_reply_to, thread_ids, kind, related_mail_id,
         from_address, from_name, to_addresses, cc_addresses, reply_to, subject, sent_at, received_at,
         size, truncated, body_text, body_html, attachments, bounce, parse_error)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

const SQL_EXISTS = `SELECT 1 FROM mail_inbox WHERE mailbox = ? AND uid_validity = ? AND uid = ? LIMIT 1`;

/** As já copiadas da caixa do sistema passam a ser da caixa cadastrada com o mesmo endereço. */
const SQL_ASSIGN_MAILBOX = `UPDATE mail_inbox SET account_id = ? WHERE mailbox = ? AND account_id IS NULL`;

/** O envio nosso com um destes Message-IDs. Mais recente primeiro (Message-ID é único na prática). */
function buildFindRelatedSql(count) {
    return `
        SELECT id, requested_by, status, smtp_message_id
          FROM mail_queue
         WHERE smtp_message_id IN (${new Array(count).fill('?').join(', ')})
         ORDER BY id DESC`;
}

/** Só a primeira resposta conta como "respondido em". */
const SQL_MARK_REPLIED = `UPDATE mail_queue SET replied_at = COALESCE(replied_at, ?) WHERE id = ?`;

/**
 * Só o que saiu vira `bounced`. Um aviso atrasado de um e-mail cancelado ou
 * já devolvido não mexe em nada.
 */
const SQL_MARK_BOUNCED = `
    UPDATE mail_queue SET status = 'bounced', message = ?, bounced_at = COALESCE(bounced_at, NOW())
     WHERE id = ? AND status = 'sent'`;

module.exports = {
    buildListSql,
    buildFindRelatedSql,
    SQL_FIND,
    SQL_LIST_FOR_MAIL,
    SQL_GET_STATE,
    SQL_SAVE_STATE,
    SQL_NOTE_RUN,
    SQL_INSERT,
    SQL_EXISTS,
    SQL_ASSIGN_MAILBOX,
    SQL_MARK_REPLIED,
    SQL_MARK_BOUNCED,
};
