-- ============================================================
-- E-mail — Histórico das caixas (GIPP-003, achado S-03 da segurança)
-- Execute no banco `global` (10.10.10.99), ANTES do deploy: o backend novo grava
-- aqui na mesma transação de ligar ou desligar uma pessoa (sem a tabela, falha).
--
-- Quem está ligado a uma caixa lê tudo o que chegou nela, e desligar apaga o
-- vínculo. Esta tabela guarda quem ligou, quem desligou e quando.
-- O sistema só INCLUI: não há UPDATE nem DELETE dela no código.
--
-- Sem chave estrangeira de propósito: o histórico fica mesmo se a caixa sair.
-- Pode rodar mais de uma vez. Não altera nenhuma tabela existente.
-- ============================================================

CREATE TABLE IF NOT EXISTS `global`.`mail_account_events` (
    `id`          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `account_id`  INT UNSIGNED    NOT NULL COMMENT 'mail_accounts.id',
    `action`      ENUM('created','password_changed','linked','unlinked') NOT NULL,
    `user_id`     INT             NULL COMMENT '_user.id ligado ou desligado; NULL nas outras ações',
    `actor_id`    INT             NOT NULL COMMENT '_user.id de quem fez',
    `created_at`  DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (`id`),
    KEY `idx_mail_account_events_account` (`account_id`, `created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- ─── Consulta: quem teve acesso a cada caixa ──────────────────────────────────
-- SELECT e.created_at, a.address, e.action, p.name AS pessoa, q.name AS quem_fez
--   FROM `global`.mail_account_events e
--   LEFT JOIN `global`.mail_accounts a ON a.id = e.account_id
--   LEFT JOIN `global`._user p ON p.id = e.user_id
--   LEFT JOIN `global`._user q ON q.id = e.actor_id
--  ORDER BY e.id DESC;


-- ─── Rollback (só depois de voltar a versão anterior do backend) ──────────────
-- DROP TABLE `global`.`mail_account_events`;
