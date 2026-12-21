-- =============================================================================
-- OCPP — Planilha de vínculos: PENDÊNCIA marcada à mão
--
-- Na revisão, a linha pode ser marcada "Pendente" com um motivo: migrar deixa
-- a ocorrência pendente (status 2) com ele — igual ao "Aguardando…" do número.
-- Só para a tabela já criada (o ocpp-link-migration-deploy.sql novo já traz a coluna).
-- =============================================================================

ALTER TABLE ocpp_link_migration
    ADD COLUMN manual_pending_reason VARCHAR(500) NULL
        COMMENT 'pendência marcada à mão na revisão (motivo)' AFTER as_update;
