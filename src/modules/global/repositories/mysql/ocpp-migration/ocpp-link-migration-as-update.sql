-- =============================================================================
-- OCPP — Planilha de vínculos: "Nº do B.O." que é COMENTÁRIO
--
-- Na revisão, a linha pode ser marcada "É comentário": migrar grava o texto
-- como ATUALIZAÇÃO da ocorrência (na data da linha), sem B.O. Só para a
-- tabela já criada (o ocpp-link-migration-deploy.sql novo já traz a coluna).
-- =============================================================================

ALTER TABLE ocpp_link_migration
    ADD COLUMN as_update TINYINT(1) NOT NULL DEFAULT 0
        COMMENT '1 = o "Nº do B.O." é comentário: migra como atualização da ocorrência' AFTER police_report_candidates;
