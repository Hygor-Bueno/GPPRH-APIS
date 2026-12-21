-- =============================================================================
-- OCPP — Migração TEMPORÁRIA dos VÍNCULOS ocorrência × B.O. (planilha)
--
-- Planilha: Ocorrência | Loja | Data | Mês | Semana | Natureza | Descrição |
-- BO | Nº do Boletim de Ocorrência. A ocorrência e o B.O. já estão no OCPP;
-- migrar = preencher ocpp_police_reports.occurrence_id_fk. Número "Aguardando…"
-- (B.O. ainda não saiu): migrar deixa a ocorrência PENDENTE (status 2) com o texto.
-- Exige ocpp_occurrences.pending_reason (ocpp-occurrence-pending.sql).
--
-- Tabela já criada antes da pendência? Rode só:
--   ALTER TABLE ocpp_link_migration ADD COLUMN pending_reason VARCHAR(500) NULL AFTER police_report_candidates;
--
-- A planilha NÃO é guardada: só as linhas, com o SHA-256 do arquivo (reimportar
-- o mesmo arquivo não duplica). Remover junto com o resto da migração:
--   DROP TABLE ocpp_link_migration;
-- =============================================================================

CREATE TABLE IF NOT EXISTS ocpp_link_migration (
    id                        INT UNSIGNED  NOT NULL AUTO_INCREMENT,
    file_hash                 CHAR(64)      NOT NULL,
    file_name                 VARCHAR(255)  NOT NULL,
    sheet_name                VARCHAR(100)  NOT NULL,
    row_no                    INT UNSIGNED  NOT NULL,

    raw_date                  VARCHAR(50)   NULL,
    raw_store                 VARCHAR(255)  NULL,
    raw_title                 VARCHAR(500)  NULL COMMENT 'coluna "Ocorrência" (título/caso)',
    raw_nature                VARCHAR(255)  NULL,
    raw_description           TEXT          NULL,
    raw_has_report            VARCHAR(50)   NULL COMMENT 'coluna "BO"',
    raw_report_number         VARCHAR(100)  NULL COMMENT 'coluna "Nº do Boletim de Ocorrência"',

    override_occurrence_id    INT UNSIGNED  NULL COMMENT 'ocorrência escolhida na revisão',
    override_police_report_id INT UNSIGNED  NULL COMMENT 'B.O. escolhido na revisão',

    occurrence_id_fk          INT UNSIGNED  NULL,
    police_report_id_fk       INT UNSIGNED  NULL,
    occurrence_candidates     VARCHAR(255)  NULL COMMENT 'ocorrências possíveis — sugestões',
    police_report_candidates  VARCHAR(255)  NULL COMMENT 'B.O.s possíveis — sugestões',
    as_update                 TINYINT(1)    NOT NULL DEFAULT 0 COMMENT '1 = o "Nº do B.O." é comentário: migra como atualização da ocorrência',
    manual_pending_reason     VARCHAR(500)  NULL COMMENT 'pendência marcada à mão na revisão (motivo)',
    pending_reason            VARCHAR(500)  NULL COMMENT 'número "Aguardando…": migrar deixa a ocorrência pendente com este texto',

    status      ENUM('pending','validated','review','processing','migrated','error','ignored') NOT NULL DEFAULT 'pending',
    issue_code  VARCHAR(40)   NULL,
    issue_detail VARCHAR(255) NULL,

    imported_by INT           NULL,
    migrated_by INT           NULL,
    created_at  DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at  DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

    PRIMARY KEY (id),
    UNIQUE KEY uq_ocpp_link_migration_row (file_hash, sheet_name, row_no),
    KEY ix_ocpp_link_migration_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
