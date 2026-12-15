-- =============================================================================
-- OCPP — Migração TEMPORÁRIA das planilhas de ocorrências (banco `global`)
--
-- As planilhas NÃO ficam guardadas: o .xlsx é lido em memória no upload e só
-- as linhas vão para `ocpp_occurrence_migration` (texto original + o que foi
-- resolvido). Terminada a migração, rodar o bloco ROLLBACK no fim: as
-- ocorrências migradas ficam (são linhas normais de `ocpp_occurrences`).
-- Roteiro: docs/ocpp-migracao-ocorrencias.md
-- =============================================================================

CREATE TABLE ocpp_occurrence_migration (
    id                    INT UNSIGNED      NOT NULL AUTO_INCREMENT,
    file_hash             CHAR(64)          NOT NULL COMMENT 'SHA-256 do .xlsx',
    file_name             VARCHAR(255)      NOT NULL,
    sheet_name            VARCHAR(100)      NOT NULL,
    row_no                INT UNSIGNED      NOT NULL COMMENT 'linha na aba (1 = cabeçalho)',
    raw_date              VARCHAR(50)       NULL COMMENT 'AAAA-MM-DD se a célula era data; senão o texto',
    raw_store             VARCHAR(255)      NULL,
    raw_nature            VARCHAR(255)      NULL,
    raw_title             VARCHAR(500)      NULL,
    raw_description       TEXT              NULL,
    raw_actions           TEXT              NULL,
    override_branch_code  VARCHAR(10)       NULL COMMENT 'correção só desta linha',
    override_nature_id    INT UNSIGNED      NULL COMMENT 'correção só desta linha',
    allow_duplicate       TINYINT(1)        NOT NULL DEFAULT 0,
    occurred_at           DATE              NULL COMMENT 'resolvidos na validação',
    branch_code           VARCHAR(10)       NULL,
    nature_id_fk          INT UNSIGNED      NULL,
    branch_candidates     VARCHAR(255)      NULL COMMENT 'filiais possíveis (loja ambígua) — sugestões',
    nature_candidates     VARCHAR(100)      NULL COMMENT 'naturezas possíveis (palavras-chave ambíguas) — sugestões',
    status                ENUM('pending','validated','review','processing','migrated','error','ignored') NOT NULL DEFAULT 'pending',
    issue_code            VARCHAR(50)       NULL COMMENT 'primeiro motivo',
    issue_detail          VARCHAR(255)      NULL COMMENT 'todos os motivos',
    occurrence_id_fk      INT UNSIGNED      NULL COMMENT 'ocorrência criada',
    imported_by           INT               NOT NULL,
    migrated_by           INT               NULL,
    created_at            DATETIME          NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at            DATETIME          NULL ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_ocpp_occ_mig_source (file_hash, sheet_name, row_no),
    KEY idx_ocpp_occ_mig_status (status, issue_code),
    KEY idx_ocpp_occ_mig_dup (occurred_at, branch_code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Equivalência texto da planilha → destino. Mapear uma vez vale para todas as
-- linhas (e planilhas) com o mesmo texto normalizado. `kind` permite reusar
-- na migração dos B.O.s.
CREATE TABLE ocpp_migration_map (
    kind        ENUM('branch','nature') NOT NULL,
    source_key  VARCHAR(255)            NOT NULL COMMENT 'texto normalizado',
    target      VARCHAR(20)             NOT NULL COMMENT 'branch_code ou id da natureza',
    created_by  INT                     NOT NULL,
    created_at  DATETIME                NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (kind, source_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- =============================================================================
-- ROLLBACK (depois de terminar a migração e remover o código)
-- =============================================================================
-- DROP TABLE ocpp_migration_map;
-- DROP TABLE ocpp_occurrence_migration;
