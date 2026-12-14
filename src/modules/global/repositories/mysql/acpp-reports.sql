-- =============================================================================
-- ACPP — fila de análises (relatório de Lucratividade em Excel + PDF)
-- Banco: global (poolGlobal). Rodar UMA vez antes do deploy.
--
-- Quem grava: a API enfileira (POST /acpp/reports); só o worker
-- `acpp-report-worker` (app PM2, instances: 1) executa. Todos com ACPP_USE
-- veem todas as análises, com o nome de quem pediu (decisão de 2026-12-08).
-- Planilha e PDF vão pelo FileService (`_files`, storage/uploads/ACPP/...);
-- a fila guarda só os `_files.id`. Nada é apagado automaticamente.
--
-- Tabela criada antes de 2026-12-09? Rode acpp-reports-file-service.sql.
-- Tabela criada antes de 2026-12-11? Rode acpp-reports-stock.sql (Estoque).
-- =============================================================================

CREATE TABLE IF NOT EXISTS acpp_reports (
    id                 INT UNSIGNED     NOT NULL AUTO_INCREMENT,
    kind               VARCHAR(20)      NOT NULL DEFAULT 'profitability',
    requested_by       INT              NOT NULL COMMENT '_user.id de quem pediu',
    requested_by_name  VARCHAR(150)     NOT NULL,
    params             JSON             NOT NULL COMMENT 'pedido como veio da tela',
    request            JSON             NOT NULL COMMENT 'pedido validado: códigos + rótulos',
    filters_label      VARCHAR(500)     NULL,
    p1_start           DATE             NULL COMMENT 'estoque só de hoje: NULL',
    p1_end             DATE             NULL,
    p2_start           DATE             NOT NULL,
    p2_end             DATE             NOT NULL,
    status             ENUM('queued','running','done','error','cancelled','interrupted') NOT NULL DEFAULT 'queued',
    message            VARCHAR(500)     NULL,
    cancel_requested   TINYINT(1)       NOT NULL DEFAULT 0,
    margin0            DECIMAL(12,8)    NULL COMMENT 'lucratividade % do período 1 (fração)',
    margin1            DECIMAL(12,8)    NULL COMMENT 'lucratividade % do período 2 (fração)',
    summary            JSON             NULL COMMENT 'estoque: {value, items, v1, v2}',
    xlsx_file          VARCHAR(100)     NULL COMMENT 'LEGADO (até 2026-12-08): nome em storage/acpp/reports',
    pdf_file           VARCHAR(100)     NULL COMMENT 'LEGADO (até 2026-12-08)',
    xlsx_file_id       INT              NULL COMMENT '_files.id da planilha (FileService, módulo ACPP)',
    pdf_file_id        INT              NULL COMMENT '_files.id do PDF (FileService, módulo ACPP)',
    warnings           JSON             NULL,
    error_detail       VARCHAR(1000)    NULL COMMENT 'erro técnico (não vai para a tela)',
    created_at         DATETIME         NOT NULL DEFAULT CURRENT_TIMESTAMP,
    started_at         DATETIME         NULL,
    finished_at        DATETIME         NULL,
    PRIMARY KEY (id),
    KEY idx_acpp_reports_status (status, id),
    KEY idx_acpp_reports_user (requested_by, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
