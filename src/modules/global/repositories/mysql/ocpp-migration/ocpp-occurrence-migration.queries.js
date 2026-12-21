/**
 * @fileoverview SQL da migração TEMPORÁRIA das planilhas de ocorrências
 * (`ocpp_occurrence_migration` + `ocpp_migration_map`). DDL ao lado, em
 * `ocpp-occurrence-migration-deploy.sql`.
 *
 * Toda troca de status é `UPDATE ... WHERE status IN (<anteriores>)`: com duas
 * instâncias da API, só uma processa cada linha.
 *
 * @module modules/global/repositories/mysql/ocpp-migration/ocpp-occurrence-migration.queries
 */

const ROW_COLUMNS = `
    m.id, m.file_hash, m.file_name, m.sheet_name, m.row_no,
    m.raw_date, m.raw_store, m.raw_nature, m.raw_title, m.raw_description, m.raw_actions,
    m.override_branch_code, m.override_nature_id, m.allow_duplicate,
    DATE_FORMAT(m.occurred_at, '%Y-%m-%d') AS occurred_at, m.branch_code, m.nature_id_fk, n.title AS nature_title,
    m.branch_candidates, m.nature_candidates,
    m.status, m.issue_code, m.issue_detail, m.occurrence_id_fk,
    DATE_FORMAT(m.created_at, '%Y-%m-%dT%H:%i:%s') AS created_at,
    DATE_FORMAT(m.updated_at, '%Y-%m-%dT%H:%i:%s') AS updated_at`;

const ROW_FROM = `
    FROM ocpp_occurrence_migration m
    LEFT JOIN ocpp_natures n ON n.id = m.nature_id_fk`;

/** Lote: `VALUES ?` com `[[file_hash, file_name, sheet_name, row_no, raw_date, ..., imported_by], ...]`. Reimportar não duplica. */
const SQL_INSERT_ROWS = `
    INSERT IGNORE INTO ocpp_occurrence_migration
        (file_hash, file_name, sheet_name, row_no, raw_date, raw_store, raw_nature,
         raw_title, raw_description, raw_actions, imported_by)
    VALUES ?`;

const SQL_SUMMARY = `
    SELECT status, issue_code, COUNT(*) AS total
      FROM ocpp_occurrence_migration
     GROUP BY status, issue_code`;

const LIST_FILTERS = {
    status: { clause: 'm.status = ?', param: (v) => v },
    issue_code: { clause: 'FIND_IN_SET(?, m.issue_detail)', param: (v) => v },
    file_name: { clause: 'm.file_name = ?', param: (v) => v },
    search: {
        clause: '(m.raw_title LIKE ? OR m.raw_store LIKE ? OR m.raw_nature LIKE ?)',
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
        count: `SELECT COUNT(*) AS total FROM ocpp_occurrence_migration m ${where}`,
        countParams: params,
    };
}

const SQL_GET_ROW = `SELECT ${ROW_COLUMNS} ${ROW_FROM} WHERE m.id = ?`;

/** Linhas a (re)validar: tudo que ainda não migrou nem foi ignorado. `ids` opcional. */
function sqlRowsToValidate(withIds) {
    return `
        SELECT ${ROW_COLUMNS} ${ROW_FROM}
         WHERE m.status IN ('pending', 'review', 'validated')
           ${withIds ? 'AND m.id IN (?)' : ''}
         ORDER BY m.id`;
}

const SQL_SET_RESOLVED = `
    UPDATE ocpp_occurrence_migration
       SET occurred_at = ?, branch_code = ?, nature_id_fk = ?, branch_candidates = ?, nature_candidates = ?,
           status = ?, issue_code = ?, issue_detail = ?
     WHERE id = ? AND status IN ('pending', 'review', 'validated')`;

/**
 * Chaves para a duplicidade: linhas resolvidas (menos as ignoradas) e as
 * ocorrências que NÃO vieram da migração.
 */
const SQL_DUPLICATE_SOURCES = `
    SELECT m.id, DATE_FORMAT(m.occurred_at, '%Y-%m-%d') AS occurred_at, m.branch_code, m.raw_title AS title
      FROM ocpp_occurrence_migration m
     WHERE m.occurred_at IS NOT NULL AND m.branch_code IS NOT NULL AND m.status <> 'ignored'`;

const SQL_EXISTING_OCCURRENCES = `
    SELECT DATE_FORMAT(o.occurred_at, '%Y-%m-%d') AS occurred_at, o.branch_code, o.title
      FROM ocpp_occurrences o
     WHERE NOT EXISTS (SELECT 1 FROM ocpp_occurrence_migration m WHERE m.occurrence_id_fk = o.id)`;

/** Prontas para migrar, na ordem da planilha. `ids` opcional. */
function sqlValidatedIds(withIds) {
    return `
        SELECT id FROM ocpp_occurrence_migration
         WHERE status = 'validated' ${withIds ? 'AND id IN (?)' : ''}
         ORDER BY file_name, sheet_name, row_no
         LIMIT ?`;
}

const SQL_CLAIM = `
    UPDATE ocpp_occurrence_migration SET status = 'processing'
     WHERE id = ? AND status = 'validated'`;

const SQL_MARK_MIGRATED = `
    UPDATE ocpp_occurrence_migration
       SET status = 'migrated', occurrence_id_fk = ?, migrated_by = ?, issue_code = NULL, issue_detail = NULL
     WHERE id = ? AND status = 'processing'`;

const SQL_MARK_ERROR = `
    UPDATE ocpp_occurrence_migration
       SET status = 'error', issue_code = 'MIGRATION_FAILED', issue_detail = ?
     WHERE id = ? AND status = 'processing'`;

/** Erro, e "processando" parado há mais de 15 min (instância caiu no meio), voltam para validar. */
const SQL_RETRY = `
    UPDATE ocpp_occurrence_migration
       SET status = 'pending', issue_code = NULL, issue_detail = NULL
     WHERE status = 'error'
        OR (status = 'processing' AND updated_at < NOW() - INTERVAL 15 MINUTE)`;

const SQL_IGNORE = `
    UPDATE ocpp_occurrence_migration SET status = 'ignored'
     WHERE id = ? AND status NOT IN ('migrated', 'processing')`;

const SQL_RESTORE = `
    UPDATE ocpp_occurrence_migration SET status = 'pending'
     WHERE id = ? AND status = 'ignored'`;

/** Correção da linha: `SET ?` com a lista fechada do adapter. Volta para validar. */
const SQL_PATCH_ROW = `
    UPDATE ocpp_occurrence_migration SET ?, status = 'pending'
     WHERE id = ? AND status NOT IN ('migrated', 'processing', 'ignored')`;

/** Textos que ainda travam linhas, para mapear em bloco. */
const SQL_UNMAPPED = {
    branch: `
        SELECT raw_store AS raw, COUNT(*) AS total FROM ocpp_occurrence_migration
         WHERE status = 'review' AND (FIND_IN_SET('BRANCH_UNMAPPED', issue_detail) OR FIND_IN_SET('BRANCH_AMBIGUOUS', issue_detail))
         GROUP BY raw_store`,
    nature: `
        SELECT raw_nature AS raw, COUNT(*) AS total FROM ocpp_occurrence_migration
         WHERE status = 'review' AND raw_nature IS NOT NULL AND raw_nature <> ''
           AND (FIND_IN_SET('NATURE_UNMAPPED', issue_detail) OR FIND_IN_SET('NATURE_AMBIGUOUS', issue_detail))
         GROUP BY raw_nature`,
};

const SQL_LIST_MAPS = `
    SELECT kind, source_key, target, DATE_FORMAT(created_at, '%Y-%m-%dT%H:%i:%s') AS created_at
      FROM ocpp_migration_map ORDER BY kind, source_key`;

const SQL_UPSERT_MAP = `
    INSERT INTO ocpp_migration_map (kind, source_key, target, created_by) VALUES (?, ?, ?, ?)
    ON DUPLICATE KEY UPDATE target = VALUES(target), created_by = VALUES(created_by), created_at = NOW()`;

const SQL_DELETE_MAP = `DELETE FROM ocpp_migration_map WHERE kind = ? AND source_key = ?`;

/**
 * Linhas JÁ MIGRADAS, com a data que a ocorrência tem hoje — para revisar o
 * ano pelo cabeçalho da planilha (`sheet-period.rules`).
 */
const SQL_MIGRATED_DATES = `
    SELECT m.id, m.file_name, m.sheet_name, m.row_no, m.raw_date, m.raw_title,
           DATE_FORMAT(m.occurred_at, '%Y-%m-%d') AS occurred_at, m.occurrence_id_fk, m.migrated_by,
           DATE_FORMAT(o.occurred_at, '%Y-%m-%d') AS occurrence_date, o.title AS occurrence_title
      FROM ocpp_occurrence_migration m
      LEFT JOIN ocpp_occurrences o ON o.id = m.occurrence_id_fk
     WHERE m.status = 'migrated'
     ORDER BY m.id`;

/** Trava a ocorrência e lê a data de hoje. */
const SQL_LOCK_OCCURRENCE_DATE = `SELECT DATE_FORMAT(occurred_at, '%Y-%m-%d') AS occurred_on FROM ocpp_occurrences WHERE id = ? FOR UPDATE`;

/** Parâmetros: `[nova data, updated_by, id, data antiga]` — só se ninguém mexeu na data depois. */
const SQL_FIX_OCCURRENCE_DATE = `
    UPDATE ocpp_occurrences
       SET occurred_at = CONCAT(?, ' ', TIME(occurred_at)), updated_by = ?
     WHERE id = ? AND DATE(occurred_at) = ?`;

/** As linhas do histórico que a própria migração criou (origem e ações), na data antiga. Parâmetros: `[nova, id, migrated_by, antiga]`. */
const SQL_FIX_MIGRATION_UPDATES = `
    UPDATE ocpp_occurrence_updates
       SET action_date = CONCAT(?, ' ', TIME(action_date))
     WHERE occurrence_id_fk = ? AND created_by = ? AND DATE(action_date) = ?`;

const SQL_FIX_MIGRATION_ROW_DATE = `
    UPDATE ocpp_occurrence_migration SET occurred_at = ? WHERE id = ? AND status = 'migrated'`;

module.exports = {
    SQL_MIGRATED_DATES,
    SQL_LOCK_OCCURRENCE_DATE,
    SQL_FIX_OCCURRENCE_DATE,
    SQL_FIX_MIGRATION_UPDATES,
    SQL_FIX_MIGRATION_ROW_DATE,
    SQL_INSERT_ROWS,
    SQL_SUMMARY,
    sqlListRows,
    SQL_GET_ROW,
    sqlRowsToValidate,
    SQL_SET_RESOLVED,
    SQL_DUPLICATE_SOURCES,
    SQL_EXISTING_OCCURRENCES,
    sqlValidatedIds,
    SQL_CLAIM,
    SQL_MARK_MIGRATED,
    SQL_MARK_ERROR,
    SQL_RETRY,
    SQL_IGNORE,
    SQL_RESTORE,
    SQL_PATCH_ROW,
    SQL_UNMAPPED,
    SQL_LIST_MAPS,
    SQL_UPSERT_MAP,
    SQL_DELETE_MAP,
};
