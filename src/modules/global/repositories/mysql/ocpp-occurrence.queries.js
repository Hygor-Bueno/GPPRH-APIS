/**
 * @fileoverview SQL de `ocpp_occurrences` e `ocpp_occurrence_updates` (OCPP).
 * Sem execução, sem I/O. Datas de exibição saem por `localDateTime()` (hora
 * local sem fuso).
 *
 * Atualização não tem DELETE: o histórico só se corrige.
 *
 * @module modules/global/repositories/mysql/ocpp-occurrence.queries
 */

const { localDateTime } = require('./mysql-datetime.sql');

// ─── Ocorrências ─────────────────────────────────────────────────────────────

const OCCURRENCE_COLUMNS = `
    o.id, ${localDateTime('o.occurred_at')}, o.branch_code, o.nature_id_fk,
    n.title AS nature_title, n.insurance_covered AS nature_insurance_covered, n.generates_bo AS nature_generates_bo,
    o.title, o.description, o.status, o.resulted_in_criminal_proceedings,
    o.created_by, cu.name AS created_by_name, o.updated_by, uu.name AS updated_by_name,
    ${localDateTime('o.created_at')}, ${localDateTime('o.updated_at')},
    (SELECT COUNT(*) FROM ocpp_police_reports pr WHERE pr.occurrence_id_fk = o.id) AS police_reports_count,
    (SELECT COUNT(*) FROM ocpp_occurrence_updates up WHERE up.occurrence_id_fk = o.id) AS updates_count,
    (SELECT DATE_FORMAT(MAX(up.action_date), '%Y-%m-%dT%H:%i:%s')
       FROM ocpp_occurrence_updates up WHERE up.occurrence_id_fk = o.id) AS last_update_at
`;

const OCCURRENCE_FROM = `
    FROM ocpp_occurrences o
    JOIN ocpp_natures n ON n.id = o.nature_id_fk
    LEFT JOIN _user cu ON cu.id = o.created_by
    LEFT JOIN _user uu ON uu.id = o.updated_by
`;

/** Filtro → cláusula. `date_end` é inclusivo: pega o dia inteiro. */
const OCCURRENCE_FILTERS = {
    date_start: { clause: 'o.occurred_at >= ?', param: v => v },
    date_end: { clause: 'o.occurred_at < DATE_ADD(?, INTERVAL 1 DAY)', param: v => v },
    branch_code: { clause: 'o.branch_code = ?', param: v => v },
    nature_id: { clause: 'o.nature_id_fk = ?', param: v => v },
    status: { clause: 'o.status = ?', param: v => v },
    resulted_in_criminal_proceedings: { clause: 'o.resulted_in_criminal_proceedings = ?', param: v => v },
    search: { clause: 'o.title LIKE ?', param: v => `%${v}%` },
};

function buildOccurrenceWhere(filters = {}) {
    const conditions = [];
    const params = [];
    for (const [key, { clause, param }] of Object.entries(OCCURRENCE_FILTERS)) {
        const value = filters[key];
        if (value === undefined || value === null || value === '') continue;
        conditions.push(clause);
        params.push(param(value));
    }
    return { where: conditions.length ? `WHERE ${conditions.join(' AND ')}` : '', params };
}

/** @param {object} filters @param {{limit: number, offset: number}} page */
function sqlListOccurrences(filters, { limit, offset }) {
    const { where, params } = buildOccurrenceWhere(filters);
    return {
        sql: `
            SELECT ${OCCURRENCE_COLUMNS}
            ${OCCURRENCE_FROM}
            ${where}
            ORDER BY o.occurred_at DESC, o.id DESC
            LIMIT ? OFFSET ?`,
        params: [...params, limit, offset],
    };
}

function sqlCountOccurrences(filters) {
    const { where, params } = buildOccurrenceWhere(filters);
    return { sql: `SELECT COUNT(*) AS total FROM ocpp_occurrences o ${where}`, params };
}

const SQL_GET_OCCURRENCE = `
    SELECT ${OCCURRENCE_COLUMNS}
    ${OCCURRENCE_FROM}
     WHERE o.id = ?`;

const SQL_INSERT_OCCURRENCE = `
    INSERT INTO ocpp_occurrences (occurred_at, branch_code, nature_id_fk, title, description, created_by)
    VALUES (?, ?, ?, ?, ?, ?)`;

/** `SET ?` com objeto: colunas da lista fechada do adapter, nunca do corpo. */
const SQL_UPDATE_OCCURRENCE = `
    UPDATE ocpp_occurrences
       SET ?
     WHERE id = ?`;

/**
 * Troca de situação só se ainda estiver como o caso de uso leu: com 2
 * instâncias da API, dois cliques simultâneos não geram duas linhas de histórico.
 * Parâmetros: `[next, updated_by, id, current]`
 */
const SQL_SET_STATUS = `
    UPDATE ocpp_occurrences
       SET status = ?, updated_by = ?
     WHERE id = ? AND status = ?`;

/** Parâmetros: `[next, updated_by, id, current]` */
const SQL_SET_CRIMINAL_PROCEEDINGS = `
    UPDATE ocpp_occurrences
       SET resulted_in_criminal_proceedings = ?, updated_by = ?
     WHERE id = ? AND resulted_in_criminal_proceedings = ?`;

// ─── Atualizações ────────────────────────────────────────────────────────────

const UPDATE_COLUMNS = `
    u.id, u.occurrence_id_fk, ${localDateTime('u.action_date')}, u.description,
    u.file_id_fk, f.file_name, f.file_type,
    u.created_by, cu.name AS created_by_name, u.updated_by, uu.name AS updated_by_name,
    ${localDateTime('u.created_at')}, ${localDateTime('u.updated_at')}
`;

const UPDATE_FROM = `
    FROM ocpp_occurrence_updates u
    LEFT JOIN _files f ON f.id = u.file_id_fk
    LEFT JOIN _user cu ON cu.id = u.created_by
    LEFT JOIN _user uu ON uu.id = u.updated_by
`;

/** Mais recente primeiro. */
const SQL_LIST_UPDATES = `
    SELECT ${UPDATE_COLUMNS}
    ${UPDATE_FROM}
     WHERE u.occurrence_id_fk = ?
     ORDER BY u.action_date DESC, u.id DESC`;

/** A atualização precisa ser DESTA ocorrência — o id da URL não basta. */
const SQL_GET_UPDATE = `
    SELECT ${UPDATE_COLUMNS}
    ${UPDATE_FROM}
     WHERE u.id = ? AND u.occurrence_id_fk = ?`;

const SQL_INSERT_UPDATE = `
    INSERT INTO ocpp_occurrence_updates (occurrence_id_fk, action_date, description, file_id_fk, created_by)
    VALUES (?, ?, ?, ?, ?)`;

const SQL_UPDATE_UPDATE = `
    UPDATE ocpp_occurrence_updates
       SET ?
     WHERE id = ?`;

module.exports = {
    sqlListOccurrences,
    sqlCountOccurrences,
    SQL_GET_OCCURRENCE,
    SQL_INSERT_OCCURRENCE,
    SQL_UPDATE_OCCURRENCE,
    SQL_SET_STATUS,
    SQL_SET_CRIMINAL_PROCEEDINGS,
    SQL_LIST_UPDATES,
    SQL_GET_UPDATE,
    SQL_INSERT_UPDATE,
    SQL_UPDATE_UPDATE,
};
