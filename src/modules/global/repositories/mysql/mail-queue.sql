-- =============================================================================
-- E-mail — fila de envio (SMTP da Locaweb)
-- Banco: global (poolGlobal, 10.10.10.99). Rodar UMA vez ANTES do deploy.
--
-- Quem grava: a API enfileira (POST /global/mail); só o worker `mail-sender`
-- (app PM2, instances: 1) envia. Anexos vão pelo FileService (`_files`,
-- módulo MAIL, restrito na rota genérica /files/:fileId); a fila guarda só os
-- `_files.id` em `attachments`. Nada é apagado automaticamente.
--
-- Estados:
--   queued       na fila (inclusive esperando nova tentativa: next_attempt_at)
--   sending      o worker está entregando ao SMTP
--   sent         o servidor SMTP aceitou
--   failed       desistiu (erro definitivo ou acabaram as tentativas)
--   cancelled    cancelado antes de sair
--   interrupted  o worker parou no meio do envio: PODE ter saído — conferir
--                antes de reenviar (nunca reenviado automaticamente)
-- =============================================================================

CREATE TABLE IF NOT EXISTS mail_queue (
    id                 INT UNSIGNED     NOT NULL AUTO_INCREMENT,
    source             VARCHAR(30)      NOT NULL DEFAULT 'API' COMMENT 'quem originou: API (tela/Postman) ou o módulo',
    requested_by       INT              NOT NULL COMMENT '_user.id de quem pediu',
    requested_by_name  VARCHAR(150)     NOT NULL,
    to_addresses       JSON             NOT NULL,
    cc_addresses       JSON             NULL,
    bcc_addresses      JSON             NULL,
    reply_to           VARCHAR(254)     NULL,
    subject            VARCHAR(255)     NOT NULL,
    body_html          MEDIUMTEXT       NULL,
    body_text          MEDIUMTEXT       NULL,
    attachments        JSON             NULL COMMENT '[{file_id, filename, size, content_type}]',
    status             ENUM('queued','sending','sent','failed','cancelled','interrupted') NOT NULL DEFAULT 'queued',
    attempts           TINYINT UNSIGNED NOT NULL DEFAULT 0,
    max_attempts       TINYINT UNSIGNED NOT NULL DEFAULT 3,
    next_attempt_at    DATETIME         NOT NULL DEFAULT CURRENT_TIMESTAMP,
    message            VARCHAR(500)     NULL COMMENT 'situação para a tela',
    error_code         VARCHAR(50)      NULL,
    error_detail       VARCHAR(1000)    NULL COMMENT 'erro técnico (não vai para a tela)',
    smtp_message_id    VARCHAR(255)     NULL,
    smtp_response      VARCHAR(500)     NULL,
    accepted           JSON             NULL,
    rejected           JSON             NULL,
    redirected_to      VARCHAR(254)     NULL COMMENT 'preenchido se saiu em modo de teste (MAIL_REDIRECT_TO)',
    created_at         DATETIME         NOT NULL DEFAULT CURRENT_TIMESTAMP,
    started_at         DATETIME         NULL,
    sent_at            DATETIME         NULL,
    finished_at        DATETIME         NULL,
    PRIMARY KEY (id),
    KEY idx_mail_queue_due (status, next_attempt_at, id),
    KEY idx_mail_queue_user (requested_by, created_at),
    KEY idx_mail_queue_sent (sent_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ─── Conferência ──────────────────────────────────────────────────────────────
-- SHOW CREATE TABLE mail_queue;
--
-- ─── Rollback (só se a tabela ainda não tiver uso real) ───────────────────────
-- DROP TABLE mail_queue;
