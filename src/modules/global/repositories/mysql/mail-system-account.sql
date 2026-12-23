-- ============================================================
-- E-mail — Caixa do sistema escolhida no banco (GIPP-003)
-- Execute no banco `global` (10.10.10.99), ANTES do deploy: o backend novo lê
-- `mail_accounts.is_system` em todo envio (sem a coluna, o e-mail para).
-- Precisa de mail-accounts.sql e mail-account-events.sql já rodados.
--
-- is_system   1 = caixa por onde sai o e-mail de quem não tem caixa própria.
--             NULL = as outras. NUNCA grave 0: o índice único aceita vários NULL
--             e um só 1, e é isso que garante UMA caixa do sistema por vez.
--
-- Este script NÃO escolhe a caixa. Enquanto nenhuma estiver marcada, o sistema
-- continua usando MAIL_USER/MAIL_PASSWORD do .env. A escolha é na tela Caixas
-- (E-mail > Caixas > "Usar no sistema"), que testa o login antes.
--
-- Pode rodar mais de uma vez: cada bloco confere o information_schema antes.
-- Não altera nem apaga dado. Rollback comentado no fim.
-- ============================================================

-- Se alguém estiver segurando a tabela, desiste em 5 s em vez de travar a fila.
SET SESSION lock_wait_timeout = 5;


-- ─── 1. Coluna e índice único ─────────────────────────────────────────────────
SET @existe := (
    SELECT COUNT(*)
      FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = 'global'
       AND TABLE_NAME   = 'mail_accounts'
       AND COLUMN_NAME  = 'is_system'
);
SET @sql := IF(@existe > 0,
    'SELECT ''mail_accounts.is_system já existe. Nada feito.'' AS resultado',
    'ALTER TABLE `global`.`mail_accounts` ADD COLUMN `is_system` TINYINT(1) NULL DEFAULT NULL COMMENT ''1 = caixa do sistema (uma só); NULL = as outras. Nunca 0'' AFTER `shared`, ADD UNIQUE KEY `uq_mail_accounts_system` (`is_system`)');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;


-- ─── 2. Histórico: quem escolheu a caixa do sistema ───────────────────────────
SET @existe := (
    SELECT COUNT(*)
      FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = 'global'
       AND TABLE_NAME   = 'mail_account_events'
       AND COLUMN_NAME  = 'action'
       AND COLUMN_TYPE LIKE '%system_set%'
);
SET @sql := IF(@existe > 0,
    'SELECT ''mail_account_events.action já tem system_set. Nada feito.'' AS resultado',
    'ALTER TABLE `global`.`mail_account_events` MODIFY COLUMN `action` ENUM(''created'',''password_changed'',''linked'',''unlinked'',''system_set'') NOT NULL');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;


-- ─── 3. Conferência (esperado: coluna = 1, indice = 1, historico = 1) ─────────
SELECT
    (SELECT COUNT(*) FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = 'global' AND TABLE_NAME = 'mail_accounts' AND COLUMN_NAME = 'is_system') AS coluna,
    (SELECT COUNT(*) FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = 'global' AND TABLE_NAME = 'mail_accounts' AND INDEX_NAME = 'uq_mail_accounts_system' AND NON_UNIQUE = 0) AS indice,
    (SELECT COUNT(*) FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = 'global' AND TABLE_NAME = 'mail_account_events' AND COLUMN_NAME = 'action'
        AND COLUMN_TYPE LIKE '%system_set%') AS historico;


-- ─── Consulta: qual é a caixa do sistema agora ────────────────────────────────
-- SELECT id, address, display_name, status, password_set_at, last_verified_at
--   FROM `global`.mail_accounts WHERE is_system = 1;


-- ─── Voltar a usar o .env, sem mexer no código ────────────────────────────────
-- Só com MAIL_USER e MAIL_PASSWORD ainda preenchidos no .env do servidor.
-- UPDATE `global`.`mail_accounts` SET is_system = NULL WHERE is_system = 1;


-- ─── Rollback (só depois de voltar a versão anterior do backend, com
--     MAIL_USER/MAIL_PASSWORD preenchidos no .env) ─────────────────────────────
-- ALTER TABLE `global`.`mail_accounts` DROP INDEX `uq_mail_accounts_system`, DROP COLUMN `is_system`;
-- O valor 'system_set' do histórico pode ficar: a versão anterior não o usa.
