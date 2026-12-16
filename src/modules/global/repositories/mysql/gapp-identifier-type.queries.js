/**
 * @fileoverview Consultas SQL puras dos tipos de identificador do ativo
 * (`gapp_identifier_type`). Sem I/O.
 *
 * @module modules/global/repositories/mysql/gapp-identifier-type.queries
 */

const TYPE_COLUMNS = 'type_code, description, is_system, status_type, created_at, updated_at';

/** Lista; `status` 0/1 filtra, `null` traz todos. Params: [status, status] */
function sqlListTypes() {
    return `
        SELECT ${TYPE_COLUMNS}
        FROM global.gapp_identifier_type
        WHERE (? IS NULL OR status_type = ?)
        ORDER BY status_type DESC, description
    `;
}

/** Params: [type_code] */
function sqlGetType() {
    return `SELECT ${TYPE_COLUMNS} FROM global.gapp_identifier_type WHERE type_code = ?`;
}

/** Params: [type_code, description, status_type] — nunca nasce como tipo do sistema (`is_system` só pelo banco). */
function sqlInsertType() {
    return `
        INSERT INTO global.gapp_identifier_type (type_code, description, is_system, status_type)
        VALUES (?, ?, 0, ?)
    `;
}

/** O código não muda (é a chave da FK). Params: [description, status_type, type_code] */
function sqlUpdateType() {
    return `
        UPDATE global.gapp_identifier_type
        SET description = ?, status_type = ?
        WHERE type_code = ?
    `;
}

module.exports = { sqlListTypes, sqlGetType, sqlInsertType, sqlUpdateType };
