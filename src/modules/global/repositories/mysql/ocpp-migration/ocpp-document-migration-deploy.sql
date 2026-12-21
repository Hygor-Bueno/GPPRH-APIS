-- =============================================================================
-- OCPP — Migração TEMPORÁRIA dos DOCUMENTOS COMPLEMENTARES dos B.O.s
--
-- PDFs com o código do B.O. no legado e a descrição no nome
-- ("1234 - Depoimento da testemunha.pdf"). Migrar grava, na ocorrência ligada
-- ao B.O. (já migrado), um comentário (atualização) com a descrição e o PDF.
-- Os PDFs vão para o armazenamento de sempre (`_files`, FileService); o mesmo
-- arquivo enviado de novo não duplica (UNIQUE file_id_fk).
--
-- Remover junto com o resto da migração:
--   DROP TABLE ocpp_document_migration;
-- =============================================================================

CREATE TABLE IF NOT EXISTS ocpp_document_migration (
    id                     INT UNSIGNED  NOT NULL AUTO_INCREMENT,
    file_id_fk             INT UNSIGNED  NOT NULL COMMENT 'PDF (_files)',
    file_name              VARCHAR(255)  NOT NULL,
    legacy_code            INT UNSIGNED  NULL COMMENT 'GIPP.gbo.codigo, lido do nome',
    description            VARCHAR(500)  NULL COMMENT 'lida do nome; corrigível na revisão',
    override_occurrence_id INT UNSIGNED  NULL COMMENT 'ocorrência escolhida à mão (dispensa o B.O.)',

    police_report_id_fk    INT UNSIGNED  NULL,
    occurrence_id_fk       INT UNSIGNED  NULL,
    update_id_fk           INT UNSIGNED  NULL COMMENT 'comentário criado',

    status                 ENUM('pending','validated','review','processing','migrated','error','ignored') NOT NULL DEFAULT 'pending',
    issue_code             VARCHAR(40)   NULL,
    issue_detail           VARCHAR(255)  NULL,

    imported_by            INT UNSIGNED  NULL,
    migrated_by            INT UNSIGNED  NULL,
    created_at             DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at             DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

    PRIMARY KEY (id),
    UNIQUE KEY uq_ocpp_doc_mig_file (file_id_fk),
    KEY idx_ocpp_doc_mig_code (legacy_code),
    KEY idx_ocpp_doc_mig_status (status, issue_code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
