/**
 * @fileoverview SQL da fila de análises do ACPP (`acpp_reports`).
 *
 * Datas saem como texto (`DATE_FORMAT`) e tempos decorridos são calculados no
 * MySQL: nenhuma conversão de fuso no Node (o banco e o container estão em
 * America/Sao_Paulo).
 *
 * @module modules/global/repositories/mysql/acpp-report.queries
 */

const COLUMNS = `
    id, kind, requested_by, requested_by_name, request, filters_label,
    DATE_FORMAT(p1_start, '%Y-%m-%d') AS p1_start, DATE_FORMAT(p1_end, '%Y-%m-%d') AS p1_end,
    DATE_FORMAT(p2_start, '%Y-%m-%d') AS p2_start, DATE_FORMAT(p2_end, '%Y-%m-%d') AS p2_end,
    status, message, cancel_requested, margin0, margin1, summary, xlsx_file_id, pdf_file_id, warnings,
    DATE_FORMAT(created_at, '%Y-%m-%dT%H:%i:%s') AS created_at,
    DATE_FORMAT(started_at, '%Y-%m-%dT%H:%i:%s') AS started_at,
    DATE_FORMAT(finished_at, '%Y-%m-%dT%H:%i:%s') AS finished_at,
    TIMESTAMPDIFF(SECOND, started_at, NOW()) AS elapsed_seconds,
    TIMESTAMPDIFF(SECOND, started_at, finished_at) AS duration_seconds`;

const SQL_INSERT_REPORT = `
    INSERT INTO acpp_reports
        (kind, requested_by, requested_by_name, params, request, filters_label,
         p1_start, p1_end, p2_start, p2_end, status, message)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?)`;

const SQL_COUNT_ACTIVE_BY_USER = `
    SELECT COUNT(*) AS total FROM acpp_reports
     WHERE requested_by = ? AND status IN ('queued', 'running')`;

const SQL_LIST_REPORTS = `SELECT ${COLUMNS} FROM acpp_reports ORDER BY id DESC LIMIT ?`;

const SQL_QUEUED_IDS = `SELECT id FROM acpp_reports WHERE status = 'queued' ORDER BY id`;

const SQL_FIND_REPORT = `SELECT ${COLUMNS} FROM acpp_reports WHERE id = ?`;

const SQL_RECENT_DURATIONS = `
    SELECT TIMESTAMPDIFF(SECOND, started_at, finished_at) AS seconds
      FROM acpp_reports
     WHERE status = 'done' AND kind = ? AND started_at IS NOT NULL AND finished_at IS NOT NULL
     ORDER BY id DESC LIMIT ?`;

const SQL_CANCEL_QUEUED = `
    UPDATE acpp_reports SET status = 'cancelled', message = ?, finished_at = NOW()
     WHERE id = ? AND status = 'queued'`;

const SQL_REQUEST_CANCEL = `
    UPDATE acpp_reports SET cancel_requested = 1, message = ?
     WHERE id = ? AND status = 'running'`;

// ─── worker ──────────────────────────────────────────────────────────────────

const SQL_INTERRUPT_RUNNING = `
    UPDATE acpp_reports SET status = 'interrupted', message = ?, finished_at = NOW()
     WHERE status = 'running'`;

const SQL_NEXT_QUEUED = `SELECT ${COLUMNS} FROM acpp_reports WHERE status = 'queued' ORDER BY id LIMIT 1`;

const SQL_CLAIM = `
    UPDATE acpp_reports SET status = 'running', message = ?, started_at = NOW()
     WHERE id = ? AND status = 'queued'`;

/** Não sobrescreve o "Cancelando..." de quem pediu para parar. */
const SQL_SET_MESSAGE = `
    UPDATE acpp_reports SET message = ? WHERE id = ? AND status = 'running' AND cancel_requested = 0`;

const SQL_CANCEL_REQUESTED = `SELECT cancel_requested FROM acpp_reports WHERE id = ?`;

const SQL_FINISH_DONE = `
    UPDATE acpp_reports
       SET status = 'done', message = ?, margin0 = ?, margin1 = ?, summary = ?, xlsx_file_id = ?, pdf_file_id = ?,
           warnings = ?, finished_at = NOW()
     WHERE id = ?`;

const SQL_FINISH = `
    UPDATE acpp_reports SET status = ?, message = ?, error_detail = ?, finished_at = NOW() WHERE id = ?`;

// ─── migração (scripts/acpp-migrate-report-files.js) ─────────────────────────

/** Prontas de antes de 2026-12-09: arquivo pelo nome em storage/acpp/reports, sem `_files`. */
const SQL_LEGACY_FILE_ROWS = `
    SELECT id, requested_by, xlsx_file, pdf_file FROM acpp_reports
     WHERE status = 'done' AND (xlsx_file_id IS NULL OR pdf_file_id IS NULL)
       AND xlsx_file IS NOT NULL AND pdf_file IS NOT NULL
     ORDER BY id`;

const SQL_SET_FILE_IDS = `
    UPDATE acpp_reports SET xlsx_file_id = ?, pdf_file_id = ?
     WHERE id = ? AND xlsx_file_id IS NULL AND pdf_file_id IS NULL`;

module.exports = {
    SQL_INSERT_REPORT,
    SQL_COUNT_ACTIVE_BY_USER,
    SQL_LIST_REPORTS,
    SQL_QUEUED_IDS,
    SQL_FIND_REPORT,
    SQL_RECENT_DURATIONS,
    SQL_CANCEL_QUEUED,
    SQL_REQUEST_CANCEL,
    SQL_INTERRUPT_RUNNING,
    SQL_NEXT_QUEUED,
    SQL_CLAIM,
    SQL_SET_MESSAGE,
    SQL_CANCEL_REQUESTED,
    SQL_FINISH_DONE,
    SQL_FINISH,
    SQL_LEGACY_FILE_ROWS,
    SQL_SET_FILE_IDS,
};
