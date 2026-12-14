-- =============================================================================
-- OCPP — Migração dos B.O.s: lista de gestores (representantes)
--
-- Só para quem JÁ rodou ocpp-police-report-migration-deploy.sql antes desta
-- versão (quem roda o deploy agora já recebe as mudanças).
--
-- Nomes da lista ficam em ocpp_migration_map com kind = 'manager'
-- (source_key = nome sem acento/pontuação, target = 'filial|matrícula').
-- A validação procura esses nomes no texto do representante, depois no da
-- vítima, e grava representative_source = 'list'.
-- =============================================================================

ALTER TABLE ocpp_migration_map
    MODIFY kind ENUM('branch','nature','victim','nature_keyword','victim_keyword','manager') NOT NULL;

ALTER TABLE ocpp_police_report_migration
    MODIFY representative_source ENUM('cpf','list','name','manual') NULL COMMENT 'list = lista de gestores';
