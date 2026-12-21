/**
 * @fileoverview SQL da migração TEMPORÁRIA dos vínculos ocorrência × B.O.
 * (`ocpp_link_migration`). DDL ao lado, em `ocpp-link-migration-deploy.sql`.
 *
 * Toda troca de status é `UPDATE ... WHERE status IN (<anteriores>)`: com duas
 * instâncias da API, só uma processa cada linha.
 *
 * @module modules/global/repositories/mysql/ocpp-migration/ocpp-link-migration.queries
 */

const ROW_COLUMNS = `
    m.id, m.file_hash, m.file_name, m.sheet_name, m.row_no,
    m.raw_date, m.raw_store, m.raw_title, m.raw_nature, m.raw_description, m.raw_has_report, m.raw_report_number,
    m.override_occurrence_id, m.override_police_report_id,
    m.occurrence_id_fk, o.title AS occurrence_title, DATE_FORMAT(o.occurred_at, '%Y-%m-%d') AS occurrence_date,
    m.police_report_id_fk, pr.report_number AS police_report_number,
    m.occurrence_candidates, m.police_report_candidates, m.pending_reason, m.as_update, m.manual_pending_reason,
    m.status, m.issue_code, m.issue_detail,
    DATE_FORMAT(m.created_at, '%Y-%m-%dT%H:%i:%s') AS created_at,
    DATE_FORMAT(m.updated_at, '%Y-%m-%dT%H:%i:%s') AS updated_at`;

const ROW_FROM = `
    FROM ocpp_link_migration m
    LEFT JOIN ocpp_occurrences o ON o.id = m.occurrence_id_fk
    LEFT JOIN ocpp_police_reports pr ON pr.id = m.police_report_id_fk`;

/** Lote: `VALUES ?`. Reimportar o mesmo arquivo não duplica. */
const SQL_INSERT_ROWS = `
    INSERT IGNORE INTO ocpp_link_migration
        (file_hash, file_name, sheet_name, row_no, raw_date, raw_store, raw_title, raw_nature,
         raw_description, raw_has_report, raw_report_number, imported_by)
    VALUES ?`;

const SQL_SUMMARY = `
    SELECT status, issue_code, COUNT(*) AS total
      FROM ocpp_link_migration
     GROUP BY status, issue_code`;

const LIST_FILTERS = {
    status: { clause: 'm.status = ?', param: (v) => v },
    issue_code: { clause: 'FIND_IN_SET(?, m.issue_detail)', param: (v) => v },
    file_name: { clause: 'm.file_name = ?', param: (v) => v },
    search: {
        clause: '(m.raw_title LIKE ? OR m.raw_store LIKE ? OR m.raw_report_number LIKE ?)',
        param: (v) => [`%${v}%`, `%${v}%`, `%${v}%`],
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
        list: `SELECT ${ROW_COLUMNS} ${ROW_FROM} ${where} ORDER BY m.file_name, m.sheet_name, m.row_no LIMIT ? OFFSET ?`,
        listParams: [...params, limit, offset],
        count: `SELECT COUNT(*) AS total FROM ocpp_link_migration m ${where}`,
        countParams: params,
    };
}

const SQL_GET_ROW = `SELECT ${ROW_COLUMNS} ${ROW_FROM} WHERE m.id = ?`;

/** Linhas a (re)validar: tudo que não migrou — e as ignoradas por "sem B.O." (podem ganhar número). */
function sqlRowsToValidate(withIds) {
    return `
        SELECT ${ROW_COLUMNS} ${ROW_FROM}
         WHERE (m.status IN ('pending', 'review', 'validated')
                OR (m.status = 'ignored' AND m.issue_code = 'NO_REPORT'))
           ${withIds ? 'AND m.id IN (?)' : ''}
         ORDER BY m.id`;
}

/** Parâmetros: `[occurrence, report, occ_candidates, report_candidates, status, issue_code, issue_detail, id]`. */
const SQL_SET_RESOLVED = `
    UPDATE ocpp_link_migration
       SET occurrence_id_fk = ?, police_report_id_fk = ?, occurrence_candidates = ?, police_report_candidates = ?, pending_reason = ?,
           status = ?, issue_code = ?, issue_detail = ?
     WHERE id = ? AND (status IN ('pending', 'review', 'validated') OR (status = 'ignored' AND issue_code = 'NO_REPORT'))`;

/** Índice das ocorrências do OCPP por data (todas — a planilha liga o histórico). */
const SQL_OCCURRENCE_INDEX = `
    SELECT id, DATE_FORMAT(occurred_at, '%Y-%m-%d') AS date, branch_code, title, status
      FROM ocpp_occurrences`;

/** Índice dos B.O.s do OCPP (o número vira chave no caso de uso). */
const SQL_REPORT_INDEX = `
    SELECT id, report_number, branch_code, DATE_FORMAT(report_date, '%Y-%m-%d') AS report_date, occurrence_id_fk
      FROM ocpp_police_reports`;

/** Detalhe das sugestões (ids das colunas `*_candidates`). */
const SQL_OCCURRENCES_BY_IDS = `
    SELECT id, DATE_FORMAT(occurred_at, '%Y-%m-%d') AS date, branch_code, title, status
      FROM ocpp_occurrences WHERE id IN (?)`;

const SQL_REPORTS_BY_IDS = `
    SELECT id, report_number, branch_code, DATE_FORMAT(report_date, '%Y-%m-%d') AS report_date, occurrence_id_fk
      FROM ocpp_police_reports WHERE id IN (?)`;

/**
 * Busca de ocorrências na revisão: data (o dia) e/ou texto — número
 * (`#123`/`123`), título ou descrição. Mais recentes primeiro.
 */
function sqlSearchOccurrences({ date, search }, limit) {
    const where = [];
    const params = [];
    if (date) { where.push('DATE(occurred_at) = ?'); params.push(date); }
    if (search) {
        const id = /^#?\d+$/.test(search) ? Number(search.replace('#', '')) : 0;
        where.push('(id = ? OR title LIKE ? OR description LIKE ?)');
        params.push(id, `%${search}%`, `%${search}%`);
    }
    return {
        sql: `SELECT id, DATE_FORMAT(occurred_at, '%Y-%m-%d') AS date, branch_code, title, status
                FROM ocpp_occurrences ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
               ORDER BY occurred_at DESC, id DESC LIMIT ?`,
        params: [...params, limit],
    };
}

/**
 * Busca de B.O.s na revisão: data do B.O. e/ou número (contém; pontos,
 * barras, hífens e espaços ignorados dos dois lados).
 */
function sqlSearchReports({ date, search }, limit) {
    const where = [];
    const params = [];
    if (date) { where.push('report_date = ?'); params.push(date); }
    if (search) {
        // Sem REGEXP_REPLACE (MySQL 5.7): tira a pontuação comum do número.
        where.push("REPLACE(REPLACE(REPLACE(REPLACE(UPPER(report_number), '.', ''), '/', ''), '-', ''), ' ', '') LIKE ?");
        params.push(`%${search.toUpperCase().replace(/[./\-\s]/g, '')}%`);
    }
    return {
        sql: `SELECT id, report_number, branch_code, DATE_FORMAT(report_date, '%Y-%m-%d') AS report_date, occurrence_id_fk
                FROM ocpp_police_reports ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
               ORDER BY report_date DESC, id DESC LIMIT ?`,
        params: [...params, limit],
    };
}

/** Trava a ocorrência (a atualização vinda da planilha só exige que exista). */
const SQL_LOCK_OCCURRENCE_EXISTS = `SELECT id FROM ocpp_occurrences WHERE id = ? FOR UPDATE`;

function sqlValidatedIds(withIds) {
    return `
        SELECT id FROM ocpp_link_migration
         WHERE status = 'validated' ${withIds ? 'AND id IN (?)' : ''}
         ORDER BY file_name, sheet_name, row_no
         LIMIT ?`;
}

const SQL_CLAIM = `UPDATE ocpp_link_migration SET status = 'processing' WHERE id = ? AND status = 'validated'`;

/**
 * O vínculo em si: só se o B.O. ainda está sem ocorrência (ou já nesta).
 * Parâmetros: `[occurrence, updated_by, report, occurrence]`.
 */
const SQL_LINK_REPORT = `
    UPDATE ocpp_police_reports
       SET occurrence_id_fk = ?, updated_by = ?
     WHERE id = ? AND (occurrence_id_fk IS NULL OR occurrence_id_fk = ?)`;

const SQL_LOCK_REPORT = `SELECT occurrence_id_fk FROM ocpp_police_reports WHERE id = ? FOR UPDATE`;
const SQL_LOCK_OCCURRENCE = `SELECT status FROM ocpp_occurrences WHERE id = ? FOR UPDATE`;

/** Linha "Aguardando…": trava a ocorrência lendo também a pendência atual. */
const SQL_LOCK_OCCURRENCE_PENDING = `SELECT status, pending_reason FROM ocpp_occurrences WHERE id = ? FOR UPDATE`;

/** Parâmetros: `[pending_reason, updated_by, id, status atual]` — mesma guarda do "marcar pendente" da tela. */
const SQL_SET_OCCURRENCE_PENDING = `
    UPDATE ocpp_occurrences
       SET status = 2, pending_reason = ?, updated_by = ?
     WHERE id = ? AND status = ?`;

const SQL_MARK_MIGRATED = `
    UPDATE ocpp_link_migration
       SET status = 'migrated', migrated_by = ?, issue_code = NULL, issue_detail = NULL
     WHERE id = ? AND status = 'processing'`;

const SQL_MARK_ERROR = `
    UPDATE ocpp_link_migration
       SET status = 'error', issue_code = 'MIGRATION_FAILED', issue_detail = ?
     WHERE id = ? AND status = 'processing'`;

const SQL_RETRY = `
    UPDATE ocpp_link_migration
       SET status = 'pending', issue_code = NULL, issue_detail = NULL
     WHERE status = 'error'
        OR (status = 'processing' AND updated_at < NOW() - INTERVAL 15 MINUTE)`;

const SQL_IGNORE = `
    UPDATE ocpp_link_migration SET status = 'ignored', issue_code = NULL, issue_detail = NULL
     WHERE id = ? AND status NOT IN ('migrated', 'processing')`;

const SQL_RESTORE = `UPDATE ocpp_link_migration SET status = 'pending' WHERE id = ? AND status = 'ignored'`;

/** Correção da linha: `SET ?` com a lista fechada do adapter. Volta para validar. */
const SQL_PATCH_ROW = `
    UPDATE ocpp_link_migration SET ?, status = 'pending'
     WHERE id = ? AND status NOT IN ('migrated', 'processing')`;

module.exports = {
    SQL_INSERT_ROWS,
    SQL_SUMMARY,
    sqlListRows,
    SQL_GET_ROW,
    sqlRowsToValidate,
    SQL_SET_RESOLVED,
    SQL_OCCURRENCE_INDEX,
    SQL_REPORT_INDEX,
    SQL_OCCURRENCES_BY_IDS,
    SQL_REPORTS_BY_IDS,
    sqlSearchOccurrences,
    sqlSearchReports,
    SQL_LOCK_OCCURRENCE_EXISTS,
    sqlValidatedIds,
    SQL_CLAIM,
    SQL_LINK_REPORT,
    SQL_LOCK_REPORT,
    SQL_LOCK_OCCURRENCE,
    SQL_LOCK_OCCURRENCE_PENDING,
    SQL_SET_OCCURRENCE_PENDING,
    SQL_MARK_MIGRATED,
    SQL_MARK_ERROR,
    SQL_RETRY,
    SQL_IGNORE,
    SQL_RESTORE,
    SQL_PATCH_ROW,
};
