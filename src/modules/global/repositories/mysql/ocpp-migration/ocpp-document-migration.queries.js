/**
 * @fileoverview SQL da migração TEMPORÁRIA dos documentos complementares dos
 * B.O.s (`ocpp_document_migration`). DDL ao lado, em
 * `ocpp-document-migration-deploy.sql`. Troca de status sempre com
 * `WHERE status IN (<anteriores>)`: com duas instâncias da API, só uma
 * processa cada linha.
 *
 * @module modules/global/repositories/mysql/ocpp-migration/ocpp-document-migration.queries
 */

const ROW_COLUMNS = `
    m.id, m.file_id_fk, m.file_name, m.legacy_code, m.description, m.override_occurrence_id,
    m.police_report_id_fk, pr.report_number, DATE_FORMAT(pr.report_date, '%Y-%m-%d') AS report_date,
    m.occurrence_id_fk, o.title AS occurrence_title, o.status AS occurrence_status,
    m.update_id_fk, m.status, m.issue_code, m.issue_detail,
    DATE_FORMAT(m.created_at, '%Y-%m-%dT%H:%i:%s') AS created_at`;

const ROW_FROM = `
    FROM ocpp_document_migration m
    LEFT JOIN ocpp_police_reports pr ON pr.id = m.police_report_id_fk
    LEFT JOIN ocpp_occurrences o ON o.id = m.occurrence_id_fk`;

/** O mesmo PDF (mesmo `_files.id`) enviado de novo não duplica. */
const SQL_INSERT_ROW = `
    INSERT IGNORE INTO ocpp_document_migration (file_id_fk, file_name, legacy_code, description, imported_by)
    VALUES (?, ?, ?, ?, ?)`;

const SQL_SUMMARY = `
    SELECT status, issue_code, COUNT(*) AS total FROM ocpp_document_migration GROUP BY status, issue_code`;

const LIST_FILTERS = {
    status: { clause: 'm.status = ?', param: (v) => v },
    issue_code: { clause: 'FIND_IN_SET(?, m.issue_detail)', param: (v) => v },
    search: {
        clause: '(m.file_name LIKE ? OR m.description LIKE ? OR CAST(m.legacy_code AS CHAR) = ?)',
        param: (v) => [`%${v}%`, `%${v}%`, String(v).replace(/^0+(?=\d)/, '')],
    },
};

/** @param {object} filters @param {{limit: number, offset: number}} page */
function sqlListRows(filters, { limit, offset }) {
    const conditions = [];
    const params = [];
    for (const [key, { clause, param }] of Object.entries(LIST_FILTERS)) {
        const value = filters[key];
        if (value === undefined || value === null || value === '') continue;
        conditions.push(clause);
        params.push(...[].concat(param(value)));
    }
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    return {
        list: `SELECT ${ROW_COLUMNS} ${ROW_FROM} ${where} ORDER BY m.legacy_code, m.file_name LIMIT ? OFFSET ?`,
        listParams: [...params, limit, offset],
        count: `SELECT COUNT(*) AS total FROM ocpp_document_migration m ${where}`,
        countParams: params,
    };
}

const SQL_GET_ROW = `SELECT ${ROW_COLUMNS} ${ROW_FROM} WHERE m.id = ?`;

function sqlRowsToValidate(withIds) {
    return `
        SELECT ${ROW_COLUMNS} ${ROW_FROM}
         WHERE m.status IN ('pending', 'review', 'validated') ${withIds ? 'AND m.id IN (?)' : ''}
         ORDER BY m.id`;
}

/** Parâmetros: `[police_report, occurrence, status, issue_code, issue_detail, id]`. */
const SQL_SET_RESOLVED = `
    UPDATE ocpp_document_migration
       SET police_report_id_fk = ?, occurrence_id_fk = ?, status = ?, issue_code = ?, issue_detail = ?
     WHERE id = ? AND status IN ('pending', 'review', 'validated')`;

/** B.O.s do legado pelo código: situação na migração dos B.O.s e a ocorrência ligada. */
const SQL_REPORTS_BY_CODES = `
    SELECT bm.legacy_code, bm.status, bm.police_report_id_fk, pr.occurrence_id_fk, pr.report_number
      FROM ocpp_police_report_migration bm
      LEFT JOIN ocpp_police_reports pr ON pr.id = bm.police_report_id_fk
     WHERE bm.legacy_code IN (?)`;

const SQL_OCCURRENCES_EXIST = `SELECT id FROM ocpp_occurrences WHERE id IN (?)`;

function sqlValidatedIds(withIds) {
    return `
        SELECT id FROM ocpp_document_migration
         WHERE status = 'validated' ${withIds ? 'AND id IN (?)' : ''}
         ORDER BY legacy_code, file_name LIMIT ?`;
}

const SQL_CLAIM = `UPDATE ocpp_document_migration SET status = 'processing' WHERE id = ? AND status = 'validated'`;

const SQL_LOCK_OCCURRENCE = `SELECT id FROM ocpp_occurrences WHERE id = ? FOR UPDATE`;

const SQL_MARK_MIGRATED = `
    UPDATE ocpp_document_migration
       SET status = 'migrated', update_id_fk = ?, migrated_by = ?, issue_code = NULL, issue_detail = NULL
     WHERE id = ? AND status = 'processing'`;

const SQL_MARK_ERROR = `
    UPDATE ocpp_document_migration
       SET status = 'error', issue_code = 'MIGRATION_FAILED', issue_detail = ?
     WHERE id = ? AND status = 'processing'`;

const SQL_RETRY = `
    UPDATE ocpp_document_migration
       SET status = 'pending', issue_code = NULL, issue_detail = NULL
     WHERE status = 'error' OR (status = 'processing' AND updated_at < NOW() - INTERVAL 15 MINUTE)`;

const SQL_IGNORE = `
    UPDATE ocpp_document_migration SET status = 'ignored', issue_code = NULL, issue_detail = NULL
     WHERE id = ? AND status NOT IN ('migrated', 'processing')`;

const SQL_RESTORE = `UPDATE ocpp_document_migration SET status = 'pending' WHERE id = ? AND status = 'ignored'`;

/** Correção da linha: `SET ?` com a lista fechada do adapter. Volta para validar. */
const SQL_PATCH_ROW = `
    UPDATE ocpp_document_migration SET ?, status = 'pending'
     WHERE id = ? AND status NOT IN ('migrated', 'processing')`;

module.exports = {
    SQL_INSERT_ROW, SQL_SUMMARY, sqlListRows, SQL_GET_ROW, sqlRowsToValidate, SQL_SET_RESOLVED,
    SQL_REPORTS_BY_CODES, SQL_OCCURRENCES_EXIST, sqlValidatedIds, SQL_CLAIM, SQL_LOCK_OCCURRENCE,
    SQL_MARK_MIGRATED, SQL_MARK_ERROR, SQL_RETRY, SQL_IGNORE, SQL_RESTORE, SQL_PATCH_ROW,
};
