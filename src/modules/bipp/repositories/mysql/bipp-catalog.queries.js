'use strict';

/**
 * @fileoverview SQL do catálogo do BIPP (espaços e apps) — banco `global`.
 * DDL: `bipp-spaces.sql`.
 *
 * @module modules/bipp/repositories/mysql/bipp-catalog.queries
 */

/** Todos os apps, com o espaço de cada um (LEFT JOIN: app pode estar sem espaço). */
const SQL_LIST_APPS = `
    SELECT a.id, a.code, a.name, a.description, a.dataset, a.status, a.sort_order,
           s.id AS space_id, s.code AS space_code, s.name AS space_name,
           s.permission_code AS space_permission, s.status AS space_status
      FROM bipp_apps a
      LEFT JOIN bipp_spaces s ON s.id = a.space_id
     ORDER BY s.name, a.sort_order, a.name`;

const SQL_LIST_SPACES = `
    SELECT id, code, name, description, permission_code, status, created_at, updated_at
      FROM bipp_spaces
     ORDER BY name`;

/** Papéis que têm a permissão de cada espaço — só para a tela de administração. */
const SQL_LIST_SPACE_ROLES = `
    SELECT p.code AS permission_code, r.id AS role_id, r.name AS role_name
      FROM _permissions p
      JOIN _role_permissions rp ON rp.permission_id = p.id
      JOIN _roles r            ON r.id = rp.role_id
     WHERE p.code LIKE 'BIPP\\_SPACE\\_%'
     ORDER BY r.name`;

const SQL_FIND_SPACE = `
    SELECT id, code, name, description, permission_code, status
      FROM bipp_spaces WHERE id = ?`;

/**
 * Permissão do espaço. ON DUPLICATE: se a permissão já existir (espaço apagado
 * à mão e recriado), reaproveita — os papéis que já a tinham continuam valendo.
 * Parâmetros: [code, description]
 */
const SQL_UPSERT_PERMISSION = `
    INSERT INTO _permissions (code, description) VALUES (?, ?)
    ON DUPLICATE KEY UPDATE description = VALUES(description)`;

/** Parâmetros: [code, name, description, permission_code] */
const SQL_INSERT_SPACE = `
    INSERT INTO bipp_spaces (code, name, description, permission_code) VALUES (?, ?, ?, ?)`;

/** Parâmetros: [name, description, status, id] — COALESCE mantém o que não veio. */
const SQL_UPDATE_SPACE = `
    UPDATE bipp_spaces
       SET name = COALESCE(?, name),
           description = COALESCE(?, description),
           status = COALESCE(?, status)
     WHERE id = ?`;

/** Parâmetros: [name, description, status, space_id_given, space_id, code] */
const SQL_UPDATE_APP = `
    UPDATE bipp_apps
       SET name = COALESCE(?, name),
           description = COALESCE(?, description),
           status = COALESCE(?, status),
           space_id = IF(?, ?, space_id)
     WHERE code = ?`;

module.exports = {
    SQL_LIST_APPS, SQL_LIST_SPACES, SQL_LIST_SPACE_ROLES, SQL_FIND_SPACE,
    SQL_UPSERT_PERMISSION, SQL_INSERT_SPACE, SQL_UPDATE_SPACE, SQL_UPDATE_APP,
};
