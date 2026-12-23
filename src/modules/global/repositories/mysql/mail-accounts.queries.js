/**
 * @fileoverview SQL das caixas de e-mail por colaborador (Fase 5).
 * DDL: `mail-accounts.sql` e `mail-system-account.sql` (`is_system`).
 *
 * `password_enc` só sai em `SQL_FIND_SECRET` (worker e "Testar conexão");
 * listas e telas nunca leem a coluna.
 *
 * @module modules/global/repositories/mysql/mail-accounts.queries
 */

const DT = (column, alias = column.split('.').pop()) => `DATE_FORMAT(${column}, '%Y-%m-%dT%H:%i:%s') AS ${alias}`;

const PUBLIC_COLUMNS = `
    a.id, a.address, a.display_name, a.shared, a.is_system, a.phone, a.status, a.status_message, a.save_to_sent, a.sent_folder,
    (a.password_enc IS NOT NULL) AS has_password,
    ${DT('a.password_set_at')}, ${DT('a.last_verified_at')}, ${DT('a.last_used_at')},
    ${DT('a.created_at')}, ${DT('a.updated_at')}`;

const SQL_LIST = `
    SELECT ${PUBLIC_COLUMNS},
           (SELECT COUNT(*) FROM mail_account_users l WHERE l.account_id = a.id) AS user_count
      FROM mail_accounts a
     ORDER BY a.display_name, a.address`;

const SQL_FIND = `SELECT ${PUBLIC_COLUMNS} FROM mail_accounts a WHERE a.id = ?`;

const SQL_FIND_SECRET = `SELECT ${PUBLIC_COLUMNS}, a.password_enc FROM mail_accounts a WHERE a.id = ?`;

const SQL_FIND_BY_ADDRESS = `SELECT a.id FROM mail_accounts a WHERE a.address = ?`;

const SQL_INSERT = `
    INSERT INTO mail_accounts
        (address, display_name, shared, phone, password_enc, password_set_at, save_to_sent, created_by, updated_by)
    VALUES (?, ?, ?, ?, ?, NOW(), ?, ?, ?)`;

const SQL_UPDATE = `
    UPDATE mail_accounts
       SET display_name = ?, shared = ?, phone = ?, save_to_sent = ?, updated_by = ?
     WHERE id = ?`;

/** Senha nova: volta a valer até prova em contrário (o teste confirma). */
const SQL_SET_PASSWORD = `
    UPDATE mail_accounts
       SET password_enc = ?, password_set_at = NOW(), status = 'active', status_message = NULL,
           last_verified_at = NULL, updated_by = ?
     WHERE id = ? AND status <> 'disabled'`;

const SQL_SET_STATUS = `UPDATE mail_accounts SET status = ?, status_message = ?, updated_by = ? WHERE id = ?`;

/** O worker marca a senha recusada (sem "quem": foi o servidor de e-mail). */
const SQL_MARK_INVALID = `
    UPDATE mail_accounts SET status = 'invalid_credentials', status_message = ?
     WHERE id = ? AND status = 'active'`;

const SQL_MARK_VERIFIED = `
    UPDATE mail_accounts
       SET last_verified_at = NOW(), sent_folder = COALESCE(?, sent_folder),
           status = IF(status = 'invalid_credentials', 'active', status),
           status_message = IF(status = 'active', NULL, status_message)
     WHERE id = ?`;

const SQL_MARK_USED = `UPDATE mail_accounts SET last_used_at = NOW(), sent_folder = COALESCE(?, sent_folder) WHERE id = ?`;

/**
 * Caixas que o `mail-receiver` lê: ativas, com senha e com alguém ligado.
 * `owner_id` é quem consta como dono dos anexos no `_files` (a pessoa que tem a
 * caixa como padrão, senão a primeira ligada). A senha não sai aqui.
 */
const SQL_LIST_RECEIVABLE = `
    SELECT a.id, a.address,
           COALESCE(MIN(CASE WHEN l.is_default = 1 THEN l.user_id END), MIN(l.user_id)) AS owner_id
      FROM mail_accounts a
      JOIN mail_account_users l ON l.account_id = a.id
     WHERE a.status = 'active' AND a.password_enc IS NOT NULL
     GROUP BY a.id, a.address
     ORDER BY a.id`;

/**
 * A caixa com este endereço, em QUALQUER situação: desativada, com senha
 * recusada ou sem ninguém ligado (`owner_id` NULL), continua sendo uma caixa.
 */
const SQL_FIND_OWNED_BY_ADDRESS = `
    SELECT a.id, COALESCE(MIN(CASE WHEN l.is_default = 1 THEN l.user_id END), MIN(l.user_id)) AS owner_id
      FROM mail_accounts a
      LEFT JOIN mail_account_users l ON l.account_id = a.id
     WHERE a.address = ?
     GROUP BY a.id`;

/**
 * A caixa do sistema, em QUALQUER situação (com a senha recusada ela continua
 * sendo a do sistema: o .env não volta a valer). Sem a senha: quem abre a caixa
 * usa `SQL_FIND_SECRET`.
 */
const SQL_FIND_SYSTEM = `
    SELECT ${PUBLIC_COLUMNS},
           (SELECT COALESCE(MIN(CASE WHEN l.is_default = 1 THEN l.user_id END), MIN(l.user_id))
              FROM mail_account_users l WHERE l.account_id = a.id) AS owner_id
      FROM mail_accounts a
     WHERE a.is_system = 1`;

/** Uma caixa do sistema por vez: solta a atual antes de marcar a nova (mesma transação). */
const SQL_CLEAR_SYSTEM = `UPDATE mail_accounts SET is_system = NULL WHERE is_system = 1`;

const SQL_SET_SYSTEM = `
    UPDATE mail_accounts SET is_system = 1, updated_by = ?
     WHERE id = ? AND status = 'active' AND password_enc IS NOT NULL`;

// ─── vínculos ────────────────────────────────────────────────────────────────

const SQL_LIST_USERS = `
    SELECT l.user_id, u.name, u.user AS login, u.status AS user_status,
           l.is_default, l.job_title, l.phone, ${DT('l.created_at')}
      FROM mail_account_users l
      JOIN _user u ON u.id = l.user_id
     WHERE l.account_id = ?
     ORDER BY u.name`;

const SQL_FIND_LINK = `
    SELECT l.account_id, l.user_id, l.is_default, l.job_title, l.phone
      FROM mail_account_users l
     WHERE l.account_id = ? AND l.user_id = ?`;

const SQL_UPSERT_LINK = `
    INSERT INTO mail_account_users (account_id, user_id, is_default, job_title, phone, created_by)
    VALUES (?, ?, ?, ?, ?, ?)
    ON DUPLICATE KEY UPDATE is_default = VALUES(is_default), job_title = VALUES(job_title), phone = VALUES(phone)`;

/** Uma caixa padrão por pessoa. */
const SQL_CLEAR_OTHER_DEFAULTS = `
    UPDATE mail_account_users SET is_default = 0 WHERE user_id = ? AND account_id <> ?`;

const SQL_DELETE_LINK = `DELETE FROM mail_account_users WHERE account_id = ? AND user_id = ?`;

/** Histórico só de inclusão (`mail-account-events.sql`): não existe UPDATE nem DELETE aqui. */
const SQL_INSERT_EVENT = `
    INSERT INTO mail_account_events (account_id, action, user_id, actor_id) VALUES (?, ?, ?, ?)`;

/** "Enviar como": as caixas da pessoa, a padrão primeiro. */
const SQL_SENDERS_FOR_USER = `
    SELECT a.id, a.address, a.display_name, a.shared, a.phone AS account_phone, a.status, a.status_message,
           l.is_default, l.job_title, l.phone AS user_phone
      FROM mail_account_users l
      JOIN mail_accounts a ON a.id = l.account_id
     WHERE l.user_id = ?
     ORDER BY l.is_default DESC, a.display_name`;

/** Matrícula, filial e tabela do Protheus: para sugerir o cargo (texto, com zeros à esquerda). */
const SQL_FIND_USER = `
    SELECT id, name, user AS login, status, registration, branch_code, table_protheus
      FROM _user WHERE id = ?`;

const SQL_SEARCH_USERS = `
    SELECT id, name, user AS login
      FROM _user
     WHERE status = 1 AND (name LIKE ? OR user LIKE ?)
     ORDER BY name
     LIMIT 20`;

module.exports = {
    SQL_LIST,
    SQL_FIND,
    SQL_FIND_SECRET,
    SQL_FIND_BY_ADDRESS,
    SQL_INSERT,
    SQL_UPDATE,
    SQL_SET_PASSWORD,
    SQL_SET_STATUS,
    SQL_MARK_INVALID,
    SQL_MARK_VERIFIED,
    SQL_MARK_USED,
    SQL_LIST_RECEIVABLE,
    SQL_FIND_OWNED_BY_ADDRESS,
    SQL_FIND_SYSTEM,
    SQL_CLEAR_SYSTEM,
    SQL_SET_SYSTEM,
    SQL_LIST_USERS,
    SQL_FIND_LINK,
    SQL_UPSERT_LINK,
    SQL_CLEAR_OTHER_DEFAULTS,
    SQL_DELETE_LINK,
    SQL_INSERT_EVENT,
    SQL_SENDERS_FOR_USER,
    SQL_FIND_USER,
    SQL_SEARCH_USERS,
};
