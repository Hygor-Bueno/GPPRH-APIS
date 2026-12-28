/**
 * @fileoverview Consultas SQL puras dos identificadores do ativo
 * (`gapp_active_identifiers`, tipos em `gapp_identifier_type`). Sem I/O.
 *
 * @module modules/global/repositories/mysql/gapp-active-identifier.queries
 */

/** Com a descrição do tipo, para a tela. */
const IDENTIFIER_COLUMNS = `
    i.identifier_id, i.active_id_fk, i.identifier_type, i.identifier_value, i.is_primary, i.created_at,
    t.description AS type_description`;
const IDENTIFIER_FROM = `
    global.gapp_active_identifiers i
    LEFT JOIN global.gapp_identifier_type t ON t.type_code = i.identifier_type`;

/** Ativo do grupo de trabalho do usuário. Params: [active_id, work_group_fk] */
function sqlActiveInGroup() {
    return 'SELECT active_id FROM global.gapp_active WHERE active_id = ? AND work_group_fk = ?';
}

/** O ativo é veículo (identificador não obrigatório)? Params: [active_id] */
function sqlActiveKind() {
    return 'SELECT active_id, is_vehicle FROM global.gapp_active WHERE active_id = ?';
}

/** Identificadores do ativo, o principal primeiro. Params: [active_id] */
function sqlListByActive() {
    return `
        SELECT ${IDENTIFIER_COLUMNS}
        FROM ${IDENTIFIER_FROM}
        WHERE i.active_id_fk = ?
        ORDER BY i.is_primary DESC, i.created_at, i.identifier_id
    `;
}

/** Um identificador do ativo. Params: [identifier_id, active_id] */
function sqlGetById() {
    return `SELECT ${IDENTIFIER_COLUMNS} FROM ${IDENTIFIER_FROM} WHERE i.identifier_id = ? AND i.active_id_fk = ?`;
}

/**
 * Dono do mesmo tipo + valor (um identificador pertence a um único ativo).
 * A collation da coluna já ignora caixa; o valor chega sem espaços nas pontas.
 * Params: [identifier_type, identifier_value]
 */
function sqlFindByValue() {
    return `
        SELECT identifier_id, active_id_fk
        FROM global.gapp_active_identifiers
        WHERE identifier_type = ? AND identifier_value = ?
        LIMIT 1
    `;
}

/**
 * Todos os identificadores com o número, em qualquer tipo (ou só no tipo, se
 * vier) — a conferência pela leitura livre. Principal primeiro.
 * Params: [identifier_value, identifier_type|null, identifier_type|null]
 */
function sqlFindAllByValue() {
    return `
        SELECT i.identifier_id, i.active_id_fk, i.identifier_type, i.identifier_value, i.is_primary
        FROM global.gapp_active_identifiers i
        WHERE i.identifier_value = ? AND (? IS NULL OR i.identifier_type = ?)
        ORDER BY i.is_primary DESC, i.identifier_id
        LIMIT 50
    `;
}

/** Params: [active_id, identifier_type, identifier_value] — nasce como não principal. */
function sqlInsert() {
    return `
        INSERT INTO global.gapp_active_identifiers (active_id_fk, identifier_type, identifier_value, is_primary, created_at)
        VALUES (?, ?, ?, 0, NOW())
    `;
}

/** Um único principal por ativo, numa instrução só. Params: [identifier_id, active_id] */
function sqlSetPrimary() {
    return 'UPDATE global.gapp_active_identifiers SET is_primary = (identifier_id = ?) WHERE active_id_fk = ?';
}

/** Params: [identifier_id, active_id] */
function sqlDelete() {
    return 'DELETE FROM global.gapp_active_identifiers WHERE identifier_id = ? AND active_id_fk = ?';
}

module.exports = {
    sqlActiveInGroup,
    sqlActiveKind,
    sqlListByActive,
    sqlGetById,
    sqlFindByValue,
    sqlFindAllByValue,
    sqlInsert,
    sqlSetPrimary,
    sqlDelete,
};
