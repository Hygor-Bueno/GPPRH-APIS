-- ============================================================
-- E-mail — Recebidos das caixas de colaborador (GIPP-003)
-- Execute no banco `global` (10.10.10.99), ANTES do deploy: o backend novo lê
-- `mail_inbox.account_id` na lista de Recebidos (sem a coluna, a lista falha).
-- Precisa de mail-inbox.sql e mail-accounts.sql já rodados.
--
-- account_id   mail_accounts.id da caixa em que a mensagem chegou.
--              NULL = caixa do sistema (tudo o que já existe continua assim).
--              É esta coluna que decide QUEM VÊ: mensagem de caixa de
--              colaborador só aparece para quem está em `mail_account_users`.
--
-- O ponto de leitura de cada caixa usa a `mail_inbox_state` que já existe, com
-- a chave `conta:<id>:INBOX` na coluna `mailbox`. Nada muda nessa tabela.
--
-- Pode rodar mais de uma vez: cada bloco confere o information_schema antes.
-- Não altera nem apaga dado. Rollback comentado no fim.
-- ============================================================

-- Se alguém estiver segurando a tabela, desiste em 5 s em vez de travar a fila.
SET SESSION lock_wait_timeout = 5;


-- ─── 1. Coluna ────────────────────────────────────────────────────────────────
SET @existe := (
    SELECT COUNT(*)
      FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = 'global'
       AND TABLE_NAME   = 'mail_inbox'
       AND COLUMN_NAME  = 'account_id'
);
SET @sql := IF(@existe > 0,
    'SELECT ''mail_inbox.account_id já existe. Nada feito.'' AS resultado',
    'ALTER TABLE `global`.`mail_inbox` ADD COLUMN `account_id` INT UNSIGNED NULL COMMENT ''mail_accounts.id da caixa lida; NULL = caixa do sistema'' AFTER `id`');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;


-- ─── 2. Índice (lista por caixa, mais recentes primeiro) ──────────────────────
SET @existe := (
    SELECT COUNT(*)
      FROM information_schema.STATISTICS
     WHERE TABLE_SCHEMA = 'global'
       AND TABLE_NAME   = 'mail_inbox'
       AND INDEX_NAME   = 'idx_mail_inbox_account'
);
SET @sql := IF(@existe > 0,
    'SELECT ''idx_mail_inbox_account já existe. Nada feito.'' AS resultado',
    'ALTER TABLE `global`.`mail_inbox` ADD INDEX `idx_mail_inbox_account` (`account_id`, `received_at`)');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;


-- ─── Conferência ──────────────────────────────────────────────────────────────
-- Tem de voltar 1 e 2:
-- SELECT (SELECT COUNT(*) FROM information_schema.COLUMNS
--          WHERE TABLE_SCHEMA = 'global' AND TABLE_NAME = 'mail_inbox' AND COLUMN_NAME = 'account_id') AS coluna,
--        (SELECT COUNT(*) FROM information_schema.STATISTICS
--          WHERE TABLE_SCHEMA = 'global' AND TABLE_NAME = 'mail_inbox' AND INDEX_NAME = 'idx_mail_inbox_account') AS indice;
--
-- Depois de ligar MAIL_IMAP_ACCOUNTS_ENABLED, quanto cada caixa já trouxe:
-- SELECT a.address, COUNT(i.id) AS mensagens, MIN(i.received_at) AS da_mais_antiga, MAX(i.received_at) AS ate
--   FROM mail_accounts a LEFT JOIN mail_inbox i ON i.account_id = a.id
--  GROUP BY a.id, a.address;


-- ─── Rollback ─────────────────────────────────────────────────────────────────
-- ⚠️  ORDEM IMPORTA. A versão anterior do backend não conhece `account_id` e
--     mostraria as mensagens das caixas pessoais a todo mundo com MAIL_MANAGE.
--     Por isso, ANTES de voltar a imagem antiga:
--       1) MAIL_IMAP_ACCOUNTS_ENABLED=false e recriar o container (para de ler);
--       2) rodar o DELETE abaixo;
--       3) só então voltar a imagem antiga;
--       4) por último, o ALTER (com o backend novo no ar, a lista falharia).
--     O DELETE apaga só a CÓPIA no banco. Os e-mails continuam nas caixas da
--     Locaweb. Os anexos copiados ficam no `_files`, no módulo MAIL (restrito).
--
--     Se a caixa do sistema também estiver em Caixas, as mensagens dela ganharam
--     `account_id` e o DELETE leva TODAS. Para preservar as que já apareciam
--     antes (recebidas desde que a leitura do sistema foi ligada), rode primeiro o
--     UPDATE — elas voltam a ser vistas por quem tem MAIL_MANAGE:
-- UPDATE `global`.`mail_inbox` SET account_id = NULL
--  WHERE mailbox NOT LIKE 'conta:%' AND received_at >= '2026-12-09 17:33:00';
--
-- DELETE FROM `global`.`mail_inbox` WHERE account_id IS NOT NULL;
-- DELETE FROM `global`.`mail_inbox_state` WHERE mailbox LIKE 'conta:%';
-- ALTER TABLE `global`.`mail_inbox` DROP INDEX `idx_mail_inbox_account`, DROP COLUMN `account_id`;
