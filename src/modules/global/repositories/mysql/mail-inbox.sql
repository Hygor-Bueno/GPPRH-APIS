-- ============================================================
-- E-mail — Fase 4: recebimento por IMAP (worker `mail-receiver`)
-- Execute UMA vez no banco `global` (10.10.10.99), DEPOIS de mail-queue.sql.
--
-- 1. mail_inbox        — o que chegou na caixa (cópia; a caixa não é alterada)
-- 2. mail_inbox_state  — até onde o worker já leu (UID), por caixa
-- 3. mail_queue        — situação `bounced`, marcas de resposta/devolução e
--                        índice no Message-ID (é por ele que a resposta liga)
--
-- Nada aqui apaga ou reescreve dado existente: só cria tabelas, acrescenta um
-- valor no FINAL do ENUM (o MySQL faz isso sem reescrever a tabela),
-- acrescenta colunas que nascem NULL e um índice.
-- ============================================================

CREATE TABLE IF NOT EXISTS mail_inbox (
    id               INT UNSIGNED     NOT NULL AUTO_INCREMENT,
    mailbox          VARCHAR(100)     NOT NULL COMMENT 'pasta IMAP lida (INBOX)',
    uid_validity     BIGINT UNSIGNED  NOT NULL,
    uid              BIGINT UNSIGNED  NOT NULL,
    message_id       VARCHAR(255)     NULL,
    in_reply_to      VARCHAR(255)     NULL,
    thread_ids       JSON             NULL COMMENT 'In-Reply-To + References, normalizados',
    kind             ENUM('reply','bounce','auto_reply','message') NOT NULL DEFAULT 'message',
    related_mail_id  INT UNSIGNED     NULL COMMENT 'mail_queue.id do envio a que se refere',
    from_address     VARCHAR(254)     NULL,
    from_name        VARCHAR(200)     NULL,
    to_addresses     JSON             NULL,
    cc_addresses     JSON             NULL,
    reply_to         VARCHAR(254)     NULL,
    subject          VARCHAR(500)     NOT NULL DEFAULT '',
    sent_at          DATETIME         NULL COMMENT 'cabeçalho Date (do remetente)',
    received_at      DATETIME         NOT NULL COMMENT 'quando chegou na caixa (IMAP INTERNALDATE)',
    size             INT UNSIGNED     NOT NULL DEFAULT 0,
    truncated        TINYINT(1)       NOT NULL DEFAULT 0 COMMENT '1 = acima do teto: só cabeçalho',
    body_text        MEDIUMTEXT       NULL,
    body_html        MEDIUMTEXT       NULL,
    attachments      JSON             NULL COMMENT '[{file_id, filename, size, content_type, inline, cid, skipped}]',
    bounce           JSON             NULL COMMENT '{original_message_id, recipients, status, diagnostic}',
    parse_error      VARCHAR(500)     NULL,
    created_at       DATETIME         NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_mail_inbox_uid (mailbox, uid_validity, uid),
    KEY idx_mail_inbox_related (related_mail_id),
    KEY idx_mail_inbox_kind (kind, received_at),
    KEY idx_mail_inbox_received (received_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS mail_inbox_state (
    mailbox       VARCHAR(100)    NOT NULL,
    uid_validity  BIGINT UNSIGNED NOT NULL,
    last_uid      BIGINT UNSIGNED NOT NULL COMMENT 'maior UID já processado',
    last_run_at   DATETIME        NULL,
    last_error    VARCHAR(500)    NULL,
    updated_at    DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (mailbox)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE mail_queue
    MODIFY status ENUM('queued','sending','sent','failed','cancelled','interrupted','bounced') NOT NULL DEFAULT 'queued',
    ADD COLUMN replied_at DATETIME NULL COMMENT 'primeira resposta de uma pessoa (mail_inbox)' AFTER finished_at,
    ADD COLUMN bounced_at DATETIME NULL COMMENT 'aviso de não entrega recebido' AFTER replied_at,
    ADD KEY idx_mail_queue_message_id (smtp_message_id);

-- ─── Conferência ──────────────────────────────────────────────────────────────
-- SHOW CREATE TABLE mail_inbox;
-- SHOW CREATE TABLE mail_inbox_state;
-- SHOW COLUMNS FROM mail_queue LIKE 'status';
-- SHOW COLUMNS FROM mail_queue LIKE '%ed_at';

-- ─── Rollback (só se nada chegou ainda) ───────────────────────────────────────
-- ALTER TABLE mail_queue DROP KEY idx_mail_queue_message_id, DROP COLUMN bounced_at, DROP COLUMN replied_at;
-- UPDATE mail_queue SET status = 'sent' WHERE status = 'bounced';
-- ALTER TABLE mail_queue MODIFY status ENUM('queued','sending','sent','failed','cancelled','interrupted') NOT NULL DEFAULT 'queued';
-- DROP TABLE mail_inbox_state;
-- DROP TABLE mail_inbox;
