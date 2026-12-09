-- =============================================================================
-- E-mail — Fase 5: caixas por colaborador (departamento ou pessoal)
-- Banco: global (poolGlobal, 10.10.10.99). Rodar UMA vez ANTES do deploy.
--
-- A TI cadastra cada caixa da Locaweb (endereço + senha) e diz quem pode
-- enviar por ela. O e-mail sai com o login DA CAIXA; numa caixa compartilhada
-- o remetente aparece como "Pessoa · Caixa".
--
-- ⚠️ A senha fica CIFRADA (AES-256-GCM) em `password_enc`. A chave NÃO está no
--    banco: é a variável MAIL_ACCOUNTS_KEY do .env do servidor. Sem a chave,
--    o conteúdo da coluna não serve para nada; perder a chave = recadastrar as
--    senhas. A API nunca devolve a senha.
--
-- O `_user` NÃO é alterado: o vínculo pessoa ↔ caixa é `mail_account_users`.
-- =============================================================================

CREATE TABLE IF NOT EXISTS mail_accounts (
    id               INT UNSIGNED  NOT NULL AUTO_INCREMENT,
    address          VARCHAR(254)  NOT NULL COMMENT 'endereço e login na Locaweb',
    display_name     VARCHAR(100)  NOT NULL COMMENT 'nome no "De:" (ex.: Suporte TI Peg Pese)',
    shared           TINYINT(1)    NOT NULL DEFAULT 0 COMMENT '1 = departamento: "De:" leva o nome da pessoa',
    phone            VARCHAR(30)   NULL COMMENT 'telefone do setor, na assinatura',
    password_enc     VARCHAR(600)  NULL COMMENT 'v1:<base64 iv|tag|cifra> — chave em MAIL_ACCOUNTS_KEY',
    password_set_at  DATETIME      NULL,
    status           ENUM('active','invalid_credentials','disabled') NOT NULL DEFAULT 'active',
    status_message   VARCHAR(500)  NULL,
    save_to_sent     TINYINT(1)    NOT NULL DEFAULT 1 COMMENT 'gravar cópia na pasta Enviados',
    sent_folder      VARCHAR(150)  NULL COMMENT 'pasta Enviados encontrada no IMAP',
    last_verified_at DATETIME      NULL,
    last_used_at     DATETIME      NULL,
    created_by       INT           NOT NULL,
    updated_by       INT           NOT NULL,
    created_at       DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at       DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_mail_accounts_address (address)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS mail_account_users (
    account_id   INT UNSIGNED  NOT NULL,
    user_id      INT           NOT NULL COMMENT '_user.id',
    is_default   TINYINT(1)    NOT NULL DEFAULT 0 COMMENT 'caixa que já vem marcada em "Enviar como"',
    job_title    VARCHAR(100)  NULL COMMENT 'cargo, na assinatura',
    phone        VARCHAR(30)   NULL COMMENT 'ramal/celular da pessoa — tem prioridade sobre o da caixa',
    created_by   INT           NOT NULL,
    created_at   DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (account_id, user_id),
    KEY idx_mail_account_users_user (user_id),
    CONSTRAINT fk_mail_account_users_account FOREIGN KEY (account_id) REFERENCES mail_accounts (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Fila: por qual caixa saiu, com que nome, a assinatura do momento do pedido
-- e o resultado da cópia em Enviados. Sem caixa = caixa do sistema (.env).
ALTER TABLE mail_queue
    ADD COLUMN account_id   INT UNSIGNED NULL AFTER source,
    ADD COLUMN from_address VARCHAR(254) NULL AFTER account_id,
    ADD COLUMN from_name    VARCHAR(200) NULL AFTER from_address,
    ADD COLUMN signature    JSON         NULL COMMENT 'dados da assinatura no momento do pedido' AFTER attachments,
    ADD COLUMN sent_copy    ENUM('saved','failed','skipped') NULL COMMENT 'cópia na pasta Enviados' AFTER redirected_to,
    ADD KEY idx_mail_queue_account (account_id, status);

-- Permissão da TI para cadastrar caixas e vínculos.
INSERT IGNORE INTO `_permissions` (code, description) VALUES
    ('MAIL_ACCOUNTS_MANAGE', 'E-mail — cadastrar as caixas da Locaweb (senha) e quem envia por cada uma');

-- Para dar a um papel (ajuste o nome):
-- INSERT IGNORE INTO `_role_permissions` (role_id, permission_id)
-- SELECT r.id, p.id FROM `_roles` r JOIN `_permissions` p ON p.code = 'MAIL_ACCOUNTS_MANAGE'
--  WHERE r.name IN ('NOME_DO_PAPEL');

-- ─── Conferência ──────────────────────────────────────────────────────────────
-- SHOW TABLES LIKE 'mail_account%';
-- SELECT COLUMN_NAME FROM information_schema.COLUMNS
--  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mail_queue'
--    AND COLUMN_NAME IN ('account_id','from_address','from_name','signature','sent_copy');
-- SELECT code FROM `_permissions` WHERE code = 'MAIL_ACCOUNTS_MANAGE';
--
-- ─── Rollback (só antes de uso real) ──────────────────────────────────────────
-- ALTER TABLE mail_queue DROP KEY idx_mail_queue_account, DROP COLUMN sent_copy, DROP COLUMN signature,
--   DROP COLUMN from_name, DROP COLUMN from_address, DROP COLUMN account_id;
-- DROP TABLE mail_account_users;
-- DROP TABLE mail_accounts;
-- DELETE rp FROM `_role_permissions` rp JOIN `_permissions` p ON p.id = rp.permission_id
--  WHERE p.code = 'MAIL_ACCOUNTS_MANAGE';
-- DELETE FROM `_permissions` WHERE code = 'MAIL_ACCOUNTS_MANAGE';
