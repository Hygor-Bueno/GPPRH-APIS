/**
 * @fileoverview SQL de `ocpp_natures` (OCPP). Sem execução, sem I/O.
 *
 * Natureza não tem DELETE: ocorrências antigas apontam para ela, então sai de
 * uso com `active = 0`.
 *
 * @module modules/global/repositories/mysql/ocpp-nature.queries
 */

const { localDateTime } = require('./mysql-datetime.sql');

const NATURE_COLUMNS = `
    n.id, n.title, n.description, n.generates_bo, n.insurance_covered, n.active,
    n.created_by, cu.name AS created_by_name, n.updated_by, uu.name AS updated_by_name,
    ${localDateTime('n.created_at')}, ${localDateTime('n.updated_at')}
`;

const NATURE_FROM = `
    FROM ocpp_natures n
    LEFT JOIN _user cu ON cu.id = n.created_by
    LEFT JOIN _user uu ON uu.id = n.updated_by
`;

/**
 * Catálogo pequeno: sem paginação. `active` null = todas.
 * Parâmetros: `[active, active, search, search]`
 */
const SQL_LIST_NATURES = `
    SELECT ${NATURE_COLUMNS}
    ${NATURE_FROM}
     WHERE (? IS NULL OR n.active = ?)
       AND (? IS NULL OR n.title LIKE ?)
     ORDER BY n.active DESC, n.title`;

const SQL_GET_NATURE = `
    SELECT ${NATURE_COLUMNS}
    ${NATURE_FROM}
     WHERE n.id = ?`;

const SQL_INSERT_NATURE = `
    INSERT INTO ocpp_natures (title, description, generates_bo, insurance_covered, created_by)
    VALUES (?, ?, ?, ?, ?)`;

/** `SET ?` com objeto: as colunas vêm da lista fechada do adapter, nunca do corpo. */
const SQL_UPDATE_NATURE = `
    UPDATE ocpp_natures
       SET ?
     WHERE id = ?`;

module.exports = {
    SQL_LIST_NATURES,
    SQL_GET_NATURE,
    SQL_INSERT_NATURE,
    SQL_UPDATE_NATURE,
};
