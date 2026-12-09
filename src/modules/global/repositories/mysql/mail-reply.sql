-- ============================================================
-- E-mail — responder um recebido (encadeado na conversa)
-- Execute uma vez no banco `global` (10.10.10.99), ANTES do deploy:
-- o backend novo grava e lê estas colunas (sem elas, todo envio falha).
--
-- reply_inbox_id    mail_inbox.id respondido (a tela mostra "resposta a #5")
-- in_reply_to       Message-ID respondido (cabeçalho In-Reply-To)
-- reply_references  Message-IDs da conversa, separados por espaço (References)
--
-- Os cabeçalhos são fotografados no pedido, como o remetente e a assinatura:
-- o worker não consulta mail_inbox na hora de enviar.
-- ============================================================

ALTER TABLE mail_queue
    ADD COLUMN reply_inbox_id   INT UNSIGNED NULL COMMENT 'mail_inbox.id respondido' AFTER sent_copy,
    ADD COLUMN in_reply_to      VARCHAR(255) NULL COMMENT 'In-Reply-To' AFTER reply_inbox_id,
    ADD COLUMN reply_references TEXT         NULL COMMENT 'References, separados por espaço' AFTER in_reply_to,
    ADD KEY idx_mail_queue_reply_inbox (reply_inbox_id);

-- ─── Conferência ──────────────────────────────────────────────────────────────
-- SELECT COLUMN_NAME FROM information_schema.COLUMNS
--  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mail_queue'
--    AND COLUMN_NAME IN ('reply_inbox_id','in_reply_to','reply_references');
--
-- ─── Rollback (só antes de uso real) ──────────────────────────────────────────
-- ALTER TABLE mail_queue DROP KEY idx_mail_queue_reply_inbox,
--   DROP COLUMN reply_references, DROP COLUMN in_reply_to, DROP COLUMN reply_inbox_id;
