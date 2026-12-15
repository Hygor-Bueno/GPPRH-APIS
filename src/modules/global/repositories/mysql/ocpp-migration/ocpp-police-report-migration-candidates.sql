-- =============================================================================
-- OCPP — Migração dos B.O.s: lojas candidatas (sugestões na validação)
--
-- Só para quem JÁ rodou ocpp-police-report-migration-deploy.sql antes desta
-- versão. Loja ambígua passa a guardar as filiais possíveis (CNPJ, palavra-
-- chave ou nome), como a natureza já guarda em nature_candidates.
-- Depois de aplicar: "Validar".
-- =============================================================================

ALTER TABLE ocpp_police_report_migration
    ADD COLUMN branch_candidates VARCHAR(255) NULL COMMENT 'filiais possíveis (loja ambígua) — sugestões' AFTER nature_id_fk;
