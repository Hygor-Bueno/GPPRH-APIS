-- =============================================================================
-- OCPP — Migração dos B.O.s: textos inteiros + naturezas candidatas
--
-- Só para quem JÁ rodou ocpp-police-report-migration-deploy.sql antes desta
-- versão (quem roda o deploy agora já recebe as mudanças).
--
-- 1. Vítima, local, representante e natureza deixam de ser cortados em 500
--    caracteres (o CNPJ/CPF ficava de fora em parte das linhas).
-- 2. nature_candidates: naturezas achadas num B.O. com vários crimes — a tela
--    mostra só essas na escolha.
--
-- Depois de aplicar: "Carregar do legado" de novo (só atualiza os textos
-- brutos; correções, representante e PDF ficam) e "Validar".
-- =============================================================================

ALTER TABLE ocpp_police_report_migration
    MODIFY raw_victim         TEXT NULL COMMENT 'vitima (inteiro)',
    MODIFY raw_location       TEXT NULL COMMENT 'local — 2º critério da loja (inteiro)',
    MODIFY raw_representative TEXT NULL COMMENT 'representante (inteiro)',
    MODIFY raw_nature         TEXT NULL COMMENT 'natureza (inteiro)',
    ADD COLUMN nature_candidates VARCHAR(100) NULL COMMENT 'ids das naturezas possíveis (vários crimes)' AFTER nature_id_fk;
