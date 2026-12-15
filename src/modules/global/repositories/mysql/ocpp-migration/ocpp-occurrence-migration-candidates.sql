-- =============================================================================
-- OCPP — Migração das planilhas de ocorrências: sugestões na validação
--
-- Só para quem JÁ rodou ocpp-occurrence-migration-deploy.sql antes desta
-- versão. Loja ambígua guarda as filiais possíveis e natureza ambígua as
-- naturezas achadas pelas palavras-chave — viram sugestões (um clique) na
-- validação em sequência. Depois de aplicar: "Validar".
-- =============================================================================

ALTER TABLE ocpp_occurrence_migration
    ADD COLUMN branch_candidates VARCHAR(255) NULL COMMENT 'filiais possíveis (loja ambígua) — sugestões' AFTER nature_id_fk,
    ADD COLUMN nature_candidates VARCHAR(100) NULL COMMENT 'naturezas possíveis (palavras-chave ambíguas) — sugestões' AFTER branch_candidates;
