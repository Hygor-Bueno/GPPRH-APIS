-- =============================================================================
-- ACPP — arquivos da fila pelo FileService (2026-12-09)
-- Banco: global. Rodar UMA vez, ANTES de subir o código novo.
--
-- Por quê: até 2026-12-08 o worker gravava planilha e PDF direto em
-- storage/acpp/reports e a fila guardava só o nome. A análise #1 foi gerada
-- pelo container de teste (que usava este mesmo banco) e o arquivo ficou na
-- pasta do teste: a produção respondia 410 ACPP_REPORT_FILE_GONE. Agora os
-- dois arquivos vão para `_files` (módulo ACPP) e a fila guarda os ids.
--
-- Só ADICIONA colunas; nada é apagado. As colunas antigas (xlsx_file,
-- pdf_file) ficam até as análises antigas serem migradas com
-- `node scripts/acpp-migrate-report-files.js` (ver o cabeçalho do script).
-- =============================================================================

ALTER TABLE acpp_reports
    ADD COLUMN xlsx_file_id INT NULL COMMENT '_files.id da planilha (FileService, módulo ACPP)' AFTER pdf_file,
    ADD COLUMN pdf_file_id  INT NULL COMMENT '_files.id do PDF (FileService, módulo ACPP)' AFTER xlsx_file_id;

-- Conferência: as duas colunas novas aparecem, vazias.
SELECT id, status, xlsx_file, pdf_file, xlsx_file_id, pdf_file_id FROM acpp_reports ORDER BY id;
