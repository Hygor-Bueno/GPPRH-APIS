-- =============================================================================
-- OCPP — Migração dos B.O.s: local (2º critério da loja) + palavras-chave de loja
--
-- Só para quem JÁ rodou ocpp-police-report-migration-deploy.sql antes desta
-- versão (quem roda o deploy agora já recebe as duas mudanças).
-- Depois de aplicar: "Carregar do legado" de novo preenche o local das linhas
-- já carregadas (sem mexer no resto) e revalida.
-- =============================================================================

ALTER TABLE ocpp_police_report_migration
    ADD COLUMN raw_location VARCHAR(500) NULL COMMENT 'local — 2º critério da loja' AFTER raw_victim;

ALTER TABLE ocpp_migration_map
    MODIFY kind ENUM('branch','nature','victim','nature_keyword','victim_keyword') NOT NULL;
