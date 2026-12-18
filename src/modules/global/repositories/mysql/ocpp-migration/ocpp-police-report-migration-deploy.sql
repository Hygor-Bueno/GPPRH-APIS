-- =============================================================================
-- OCPP — Migração TEMPORÁRIA dos B.O.s do legado (GIPP.gbo) — banco `global`
--
-- Pré-requisito: ocpp-occurrence-migration-deploy.sql (cria ocpp_migration_map).
-- O usuário do poolGlobal precisa de SELECT em GIPP.gbo:
--   GRANT SELECT ON GIPP.gbo TO '<usuario_da_api>'@'%';
--   (representante do GIPP antigo: também GIPP.rh_dados e GIPP.rh_documentos —
--    ver ocpp-police-report-migration-legacy-representative.sql)
-- Os PDFs são enviados pela tela e gravados pelo FileService (`_files`,
-- módulo OCPP), como no cadastro. Roteiro: docs/ocpp-migracao-ocorrencias.md
-- =============================================================================

CREATE TABLE ocpp_police_report_migration (
    id                          INT UNSIGNED  NOT NULL AUTO_INCREMENT,
    legacy_code                 INT UNSIGNED  NOT NULL COMMENT 'GIPP.gbo.codigo',
    raw_number                  VARCHAR(100)  NULL COMMENT 'n_boletim',
    raw_date                    VARCHAR(30)   NULL COMMENT 'iniciado_em como texto',
    raw_victim                  TEXT          NULL COMMENT 'vitima (inteiro)',
    raw_location                TEXT          NULL COMMENT 'local — 2º critério da loja (inteiro)',
    raw_representative          TEXT          NULL COMMENT 'representante (inteiro)',
    raw_nature                  TEXT          NULL COMMENT 'natureza (inteiro)',
    override_number             VARCHAR(50)   NULL COMMENT 'correções só desta linha',
    override_date               DATE          NULL,
    override_branch_code        VARCHAR(10)   NULL,
    override_nature_id          INT UNSIGNED  NULL,
    representative_branch_code  VARCHAR(10)   NULL COMMENT 'achado por CPF/nome ou escolhido',
    representative_mat          VARCHAR(10)   NULL,
    representative_name         VARCHAR(150)  NULL,
    representative_source       ENUM('cpf','list','name','manual','legacy','not_found') NULL COMMENT 'list = lista de gestores; legacy = GIPP antigo; not_found = migra sem',
    representative_legacy_code  INT           NULL COMMENT 'GIPP.rh_dados.codigo',
    file_id_fk                  INT UNSIGNED  NULL COMMENT 'PDF enviado pela tela',
    without_file                TINYINT(1)    NOT NULL DEFAULT 0 COMMENT '1 = registro sem B.O. em arquivo: migra sem PDF',
    file_name                   VARCHAR(255)  NULL,
    report_number               VARCHAR(50)   NULL COMMENT 'resolvidos na validação',
    report_date                 DATE          NULL,
    branch_code                 VARCHAR(10)   NULL,
    nature_id_fk                INT UNSIGNED  NULL,
    branch_candidates           VARCHAR(255)  NULL COMMENT 'filiais possíveis (loja ambígua) — sugestões',
    nature_candidates           VARCHAR(100)  NULL COMMENT 'ids das naturezas possíveis (vários crimes)',
    status                      ENUM('pending','validated','review','processing','migrated','error','ignored') NOT NULL DEFAULT 'pending',
    issue_code                  VARCHAR(50)   NULL,
    issue_detail                VARCHAR(255)  NULL,
    police_report_id_fk         INT UNSIGNED  NULL COMMENT 'B.O. criado',
    loaded_by                   INT           NOT NULL,
    migrated_by                 INT           NULL,
    created_at                  DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at                  DATETIME      NULL ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_ocpp_bo_mig_legacy (legacy_code),
    KEY idx_ocpp_bo_mig_status (status, issue_code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Palavras-chave de natureza (FURTO, ROUBO...) entram na mesma tabela de equivalência.
ALTER TABLE ocpp_migration_map
    MODIFY kind ENUM('branch','nature','victim','nature_keyword','victim_keyword','manager') NOT NULL;

-- =============================================================================
-- ROLLBACK (depois de terminar a migração e remover o código)
-- =============================================================================
-- DROP TABLE ocpp_police_report_migration;
-- (ocpp_migration_map sai com o rollback da migração das ocorrências)
