/**
 * @fileoverview SQL da migração TEMPORÁRIA dos B.O.s do legado (`GIPP.gbo`
 * → `ocpp_police_report_migration` → `ocpp_police_reports`). DDL ao lado.
 * Toda troca de status é `UPDATE ... WHERE status IN (...)` (2 instâncias).
 *
 * @module modules/global/repositories/mysql/ocpp-migration/ocpp-police-report-migration.queries
 */

const ROW_COLUMNS = `
    m.id, m.legacy_code, m.raw_number, m.raw_date, m.raw_victim, m.raw_location, m.raw_representative, m.raw_nature,
    m.override_number, DATE_FORMAT(m.override_date, '%Y-%m-%d') AS override_date, m.override_branch_code, m.override_nature_id,
    m.representative_branch_code, m.representative_mat, m.representative_name, m.representative_source, m.representative_legacy_code,
    m.file_id_fk, m.file_name, m.without_file,
    m.report_number, DATE_FORMAT(m.report_date, '%Y-%m-%d') AS report_date, m.branch_code, m.nature_id_fk, n.title AS nature_title, m.nature_candidates, m.branch_candidates,
    m.status, m.issue_code, m.issue_detail, m.police_report_id_fk`;

const ROW_FROM = `
    FROM ocpp_police_report_migration m
    LEFT JOIN ocpp_natures n ON n.id = m.nature_id_fk`;

/**
 * Copia o legado com os textos INTEIROS (vítima e representante passam de 500
 * caracteres; cortar perdia CNPJ e CPF). Rodar de novo traz os códigos novos
 * e só ATUALIZA os textos brutos dos já carregados — correções, representante
 * e PDF da linha ficam. `?` = quem carregou.
 */
const SQL_LOAD_LEGACY = `
    INSERT INTO ocpp_police_report_migration
        (legacy_code, raw_number, raw_date, raw_victim, raw_location, raw_representative, raw_nature, loaded_by)
    SELECT b.codigo,
           LEFT(TRIM(CAST(b.n_boletim AS CHAR)), 100),
           LEFT(TRIM(CAST(b.iniciado_em AS CHAR)), 30),
           TRIM(b.vitima),
           TRIM(b.local),
           TRIM(b.representante),
           TRIM(b.natureza),
           ?
      FROM GIPP.gbo b
    ON DUPLICATE KEY UPDATE
        raw_victim = VALUES(raw_victim),
        raw_location = VALUES(raw_location),
        raw_representative = VALUES(raw_representative),
        raw_nature = VALUES(raw_nature)`;

const SQL_SUMMARY = `
    SELECT status, issue_code, COUNT(*) AS total
      FROM ocpp_police_report_migration
     GROUP BY status, issue_code`;

const LIST_FILTERS = {
    status: { clause: 'm.status = ?', param: (v) => v },
    issue_code: { clause: 'FIND_IN_SET(?, m.issue_detail)', param: (v) => v },
    search: {
        clause: '(m.raw_number LIKE ? OR m.raw_victim LIKE ? OR m.raw_location LIKE ? OR m.raw_representative LIKE ? OR m.raw_nature LIKE ? OR m.legacy_code = ?)',
        param: (v) => [`%${v}%`, `%${v}%`, `%${v}%`, `%${v}%`, `%${v}%`, Number(v) || 0],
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
        list: `SELECT ${ROW_COLUMNS} ${ROW_FROM} ${where} ORDER BY m.legacy_code LIMIT ? OFFSET ?`,
        listParams: [...params, limit, offset],
        count: `SELECT COUNT(*) AS total FROM ocpp_police_report_migration m ${where}`,
        countParams: params,
    };
}

const SQL_GET_ROW = `SELECT ${ROW_COLUMNS} ${ROW_FROM} WHERE m.id = ?`;

const SQL_FIND_BY_CODE = `SELECT id, status FROM ocpp_police_report_migration WHERE legacy_code = ?`;

function sqlRowsToValidate(withIds) {
    return `
        SELECT ${ROW_COLUMNS} ${ROW_FROM}
         WHERE m.status IN ('pending', 'review', 'validated') ${withIds ? 'AND m.id IN (?)' : ''}
         ORDER BY m.legacy_code`;
}

const SQL_SET_RESOLVED = `
    UPDATE ocpp_police_report_migration
       SET report_number = ?, report_date = ?, branch_code = ?, branch_candidates = ?, nature_id_fk = ?, nature_candidates = ?,
           status = ?, issue_code = ?, issue_detail = ?
     WHERE id = ? AND status IN ('pending', 'review', 'validated')`;

/** Linhas (ainda não migradas) cujo representante veio da lista de gestores para este colaborador. */
const SQL_LIST_REPRESENTATIVE_IDS = `
    SELECT id FROM ocpp_police_report_migration
     WHERE representative_source = 'list' AND representative_branch_code = ? AND representative_mat = ?
       AND status IN ('pending', 'review', 'validated')`;

/** Desfaz o representante dessas linhas (nome tirado da lista). */
const SQL_CLEAR_REPRESENTATIVE = `
    UPDATE ocpp_police_report_migration
       SET representative_branch_code = NULL, representative_mat = NULL, representative_name = NULL, representative_source = NULL,
           representative_legacy_code = NULL
     WHERE id IN (?) AND status IN ('pending', 'review', 'validated')`;

/**
 * Representante achado (CPF/lista/nome/GIPP antigo), escolhido ou "não
 * encontrado". Só no GIPP antigo: filial/matrícula NULL e o `codigo` do
 * cadastro antigo em `representative_legacy_code`. Nunca em linha migrada.
 */
const SQL_SET_REPRESENTATIVE = `
    UPDATE ocpp_police_report_migration
       SET representative_branch_code = ?, representative_mat = ?, representative_name = ?, representative_source = ?,
           representative_legacy_code = ?
     WHERE id = ? AND status NOT IN ('migrated', 'processing')`;

/** PDF enviado. Troca o anterior enquanto não migrou. */
const SQL_SET_FILE = `
    UPDATE ocpp_police_report_migration SET file_id_fk = ?, file_name = ?, status = 'pending'
     WHERE id = ? AND status NOT IN ('migrated', 'processing')`;

function sqlValidatedIds(withIds) {
    return `
        SELECT id FROM ocpp_police_report_migration
         WHERE status = 'validated' ${withIds ? 'AND id IN (?)' : ''}
         ORDER BY legacy_code LIMIT ?`;
}

const SQL_CLAIM = `UPDATE ocpp_police_report_migration SET status = 'processing' WHERE id = ? AND status = 'validated'`;

const SQL_MARK_MIGRATED = `
    UPDATE ocpp_police_report_migration
       SET status = 'migrated', police_report_id_fk = ?, migrated_by = ?, issue_code = NULL, issue_detail = NULL
     WHERE id = ? AND status = 'processing'`;

const SQL_MARK_ERROR = `
    UPDATE ocpp_police_report_migration SET status = 'error', issue_code = 'MIGRATION_FAILED', issue_detail = ?
     WHERE id = ? AND status = 'processing'`;

const SQL_RETRY = `
    UPDATE ocpp_police_report_migration SET status = 'pending', issue_code = NULL, issue_detail = NULL
     WHERE status = 'error' OR (status = 'processing' AND updated_at < NOW() - INTERVAL 15 MINUTE)`;

const SQL_IGNORE = `UPDATE ocpp_police_report_migration SET status = 'ignored' WHERE id = ? AND status NOT IN ('migrated', 'processing')`;
const SQL_RESTORE = `UPDATE ocpp_police_report_migration SET status = 'pending' WHERE id = ? AND status = 'ignored'`;

/** Correção da linha: `SET ?` com a lista fechada do adapter. */
const SQL_PATCH_ROW = `
    UPDATE ocpp_police_report_migration SET ?, status = 'pending'
     WHERE id = ? AND status NOT IN ('migrated', 'processing', 'ignored')`;

/** Vítimas e naturezas que travam linhas, para mapear em bloco. */
const SQL_UNMAPPED = {
    victim: `
        SELECT raw_victim AS raw, COUNT(*) AS total FROM ocpp_police_report_migration
         WHERE status = 'review' AND (FIND_IN_SET('BRANCH_UNMAPPED', issue_detail) OR FIND_IN_SET('BRANCH_AMBIGUOUS', issue_detail))
         GROUP BY raw_victim`,
    nature: `
        SELECT raw_nature AS raw, COUNT(*) AS total FROM ocpp_police_report_migration
         WHERE status = 'review' AND (FIND_IN_SET('NATURE_UNMAPPED', issue_detail) OR FIND_IN_SET('NATURE_AMBIGUOUS', issue_detail))
         GROUP BY raw_nature`,
};

/**
 * O B.O. migrado. Igual ao lançamento normal, mais o representante do GIPP
 * antigo (só quando ele não está no Protheus) — colunas que só a migração grava.
 */
const SQL_INSERT_MIGRATED_REPORT = `
    INSERT INTO ocpp_police_reports
        (occurrence_id_fk, nature_id_fk, report_number, report_date, branch_code,
         representative_branch_code, representative_mat, representative_legacy_code, representative_legacy_name,
         file_id_fk, created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

module.exports = {
    SQL_INSERT_MIGRATED_REPORT,
    SQL_LOAD_LEGACY,
    SQL_SUMMARY,
    sqlListRows,
    SQL_GET_ROW,
    SQL_FIND_BY_CODE,
    sqlRowsToValidate,
    SQL_SET_RESOLVED,
    SQL_SET_REPRESENTATIVE,
    SQL_LIST_REPRESENTATIVE_IDS,
    SQL_CLEAR_REPRESENTATIVE,
    SQL_SET_FILE,
    sqlValidatedIds,
    SQL_CLAIM,
    SQL_MARK_MIGRATED,
    SQL_MARK_ERROR,
    SQL_RETRY,
    SQL_IGNORE,
    SQL_RESTORE,
    SQL_PATCH_ROW,
    SQL_UNMAPPED,
};
