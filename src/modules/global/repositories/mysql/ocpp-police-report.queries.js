/**
 * @fileoverview SQL de `ocpp_police_reports` (OCPP). Sem execução, sem I/O.
 *
 * O B.O. aponta para a ocorrência (`occurrence_id_fk`, NULL = avulso). Uma
 * ocorrência pode ter vários B.O.s. O PDF é obrigatório (`file_id_fk`) no
 * lançamento; só o B.O. migrado de registro sem documento fica sem ele. A
 * natureza (`nature_id_fk`, mesma lista das ocorrências) é obrigatória no
 * lançamento; B.O. antigo pode estar sem.
 *
 * @module modules/global/repositories/mysql/ocpp-police-report.queries
 */

const { localDateTime } = require('./mysql-datetime.sql');

const REPORT_COLUMNS = `
    r.id, r.occurrence_id_fk, o.title AS occurrence_title, o.status AS occurrence_status,
    r.nature_id_fk, n.title AS nature_title,
    r.report_number, ${localDateTime('r.report_date')}, r.branch_code,
    r.representative_branch_code, r.representative_mat, r.representative_legacy_code, r.representative_legacy_name,
    r.file_id_fk, f.file_name, f.file_type,
    r.created_by, cu.name AS created_by_name, r.updated_by, uu.name AS updated_by_name,
    ${localDateTime('r.created_at')}, ${localDateTime('r.updated_at')}
`;

const REPORT_FROM = `
    FROM ocpp_police_reports r
    LEFT JOIN ocpp_occurrences o ON o.id = r.occurrence_id_fk
    LEFT JOIN ocpp_natures n ON n.id = r.nature_id_fk
    LEFT JOIN _files f ON f.id = r.file_id_fk
    LEFT JOIN _user cu ON cu.id = r.created_by
    LEFT JOIN _user uu ON uu.id = r.updated_by
`;

/**
 * Filtros já normalizados pelo caso de uso. `representative_keys` é a lista
 * de pares filial+matrícula achada no Protheus pela busca por nome;
 * `representative_name` também acha o representante do GIPP antigo (B.O.
 * migrado), cujo nome fica no próprio B.O.
 */
function buildReportWhere(filters = {}) {
    const conditions = [];
    const params = [];
    const add = (clause, ...values) => { conditions.push(clause); params.push(...values); };

    if (filters.report_number) add('r.report_number LIKE ?', `%${filters.report_number}%`);
    if (filters.branch_code) add('r.branch_code = ?', filters.branch_code);
    if (filters.representative_branch_code) add('r.representative_branch_code = ?', filters.representative_branch_code);
    if (filters.representative_mat) add('r.representative_mat = ?', filters.representative_mat);
    if (filters.date_start) add('r.report_date >= ?', filters.date_start);
    if (filters.date_end) add('r.report_date < DATE_ADD(?, INTERVAL 1 DAY)', filters.date_end);
    if (filters.occurrence_id) add('r.occurrence_id_fk = ?', filters.occurrence_id);
    if (filters.nature_id) add('r.nature_id_fk = ?', filters.nature_id);
    if (filters.linked === 1) add('r.occurrence_id_fk IS NOT NULL');
    if (filters.linked === 0) add('r.occurrence_id_fk IS NULL');
    if (filters.representative_name) addRepresentativeName(add, filters);

    return { where: conditions.length ? `WHERE ${conditions.join(' AND ')}` : '', params };
}

/** Nome do representante: pares do Protheus OU o nome do GIPP antigo gravado no B.O. */
function addRepresentativeName(add, { representative_keys: keys, representative_name: name }) {
    const legacy = 'r.representative_legacy_name LIKE ?';
    if (!keys?.length) return add(legacy, `%${name}%`);
    // `((?, ?), (?, ?))` — mysql2 expande o array de pares.
    return add(`((r.representative_branch_code, r.representative_mat) IN (?) OR ${legacy})`,
        keys.map(k => [k.branch_code, k.registration]), `%${name}%`);
}

function sqlListReports(filters, { limit, offset }) {
    const { where, params } = buildReportWhere(filters);
    console.log(REPORT_COLUMNS)
    return {
        sql: `
            SELECT ${REPORT_COLUMNS}
            ${REPORT_FROM}
            ${where}
            ORDER BY r.report_date DESC, r.id DESC
            LIMIT ? OFFSET ?`,
        params: [...params, limit, offset],
    };
}

function sqlCountReports(filters) {
    const { where, params } = buildReportWhere(filters);
    return { sql: `SELECT COUNT(*) AS total FROM ocpp_police_reports r ${where}`, params };
}

const SQL_GET_REPORT = `
    SELECT ${REPORT_COLUMNS}
    ${REPORT_FROM}
     WHERE r.id = ?`;

const SQL_LIST_BY_OCCURRENCE = `
    SELECT ${REPORT_COLUMNS}
    ${REPORT_FROM}
     WHERE r.occurrence_id_fk = ?
     ORDER BY r.report_date DESC, r.id DESC`;

/** Aviso de número repetido. Parâmetros: `[report_number, exclude_id]` */
const SQL_COUNT_SAME_NUMBER = `
    SELECT COUNT(*) AS total
      FROM ocpp_police_reports
     WHERE report_number = ? AND id <> ?`;

const SQL_INSERT_REPORT = `
    INSERT INTO ocpp_police_reports
        (occurrence_id_fk, nature_id_fk, report_number, report_date, branch_code,
         representative_branch_code, representative_mat, file_id_fk, created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`;

/** `SET ?` com objeto: colunas da lista fechada do adapter, nunca do corpo. */
const SQL_UPDATE_REPORT = `
    UPDATE ocpp_police_reports
       SET ?
     WHERE id = ?`;

module.exports = {
    sqlListReports,
    sqlCountReports,
    SQL_GET_REPORT,
    SQL_LIST_BY_OCCURRENCE,
    SQL_COUNT_SAME_NUMBER,
    SQL_INSERT_REPORT,
    SQL_UPDATE_REPORT,
};
