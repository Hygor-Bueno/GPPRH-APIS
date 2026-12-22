/**
 * @fileoverview Queries SQL puras — Gestão de Acessos.
 *
 * Contém todas as queries SQL para gerenciamento de usuários, papéis (roles),
 * permissões e acessos a aplicações no banco `global`.
 *
 * Listas (papéis do usuário, permissões do usuário e do papel) NÃO usam
 * `GROUP_CONCAT`: ele corta em 1.024 bytes sem erro (GIPP-001). A linha
 * principal vem sem a lista, e os pares (chave, valor) vêm numa consulta à
 * parte; o texto separado por vírgula é montado em `access-list.rules.js`.
 *
 * @module modules/global/repositories/mysql/access.queries
 */

const {
    SQL_FIND_USER_PERMISSION_CODES,
    SQL_FIND_USER_ROLE_NAMES,
} = require('./session-authorization.queries');

// ─── Usuários ──────────────────────────────────────────────────────────────────

/**
 * Campos permitidos em PATCH de usuário, com seus tipos de validação.
 * @type {Object.<string, string>}
 */
const PATCH_USER_FIELDS = {
    name:          'string',
    registration:  'string',
    branch_code:   'string',
    administrator: 'bit',
    table_protheus:'string',
    ad_status:     'string',
    password:      'password'   // tipo especial: exige hash bcrypt no use-case
};

function sqlGetUsers(filters = {}) {
    let sql = `
        SELECT
            u.id,
            u.user,
            UPPER(TRIM(IF(u.name IS NULL, e.name, u.name)))                                   AS name,
            IF(u.registration IS NULL, u.id, u.registration)                                  AS registration,
            IF(u.branch_code  IS NULL, CONCAT('CSDS:', LPAD(e.com_shop_dep_sub_id, 4, '0')), u.branch_code) AS branch_code,
            u.status,
            u.administrator,
            u.ad_guid,
            u.ad_status,
            u.table_protheus,
            u.created_at,
            u.updated_at
        FROM _user u
        LEFT JOIN _employee    e  ON e.id       = u.id
        WHERE 1=1
    `;
    const params = [];

    if (filters.ad_status !== undefined) {
        sql += ` AND u.ad_status = ?`;
        params.push(filters.ad_status);
    }
    if (filters.name) {
        sql += ` AND UPPER(TRIM(IF(u.name IS NULL, e.name, u.name))) LIKE ?`;
        params.push(`%${filters.name.toUpperCase()}%`);
    }
    if (filters.registration) {
        sql += ` AND IF(u.registration IS NULL, u.id, u.registration) = ?`;
        params.push(filters.registration);
    }
    if (filters.branch_code) {
        sql += ` AND IF(u.branch_code IS NULL, CONCAT('CSDS:', LPAD(e.com_shop_dep_sub_id, 4, '0')), u.branch_code) = ?`;
        params.push(filters.branch_code);
    }

    sql += ` GROUP BY u.id ORDER BY UPPER(TRIM(IF(u.name IS NULL, e.name, u.name)))`;
    return { sql, params };
}

/**
 * Pares (usuário, papel) de todos os usuários — a coluna `roles` de
 * `GET /access/users`. Lê `_user_roles` inteira (centenas de linhas) mesmo
 * com a lista filtrada: uma consulta só sai mais barato que filtrar por ids.
 */
function sqlGetUserRolePairs() {
    return `
        SELECT DISTINCT ur.user_id, r.name
          FROM _user_roles ur
          JOIN _roles r ON r.id = ur.role_id
         ORDER BY ur.user_id, r.name
    `;
}

/**
 * Linha de um usuário, sem as listas. Papéis e permissões vêm de
 * `sqlGetUserRoleNames` e `sqlGetUserPermissionCodes`. Parâmetros: [id]
 */
function sqlGetUserById() {
    return `
        SELECT
            u.id,
            u.user,
            u.name,
            u.registration,
            u.branch_code,
            u.status,
            u.administrator,
            u.ad_guid,
            u.ad_status,
            u.table_protheus,
            u.created_at,
            u.updated_at
        FROM _user u
        WHERE u.id = ?
    `;
}

/** Papéis de um usuário, um por linha (`name`). Mesma consulta da sessão. Parâmetros: [user_id] */
function sqlGetUserRoleNames() {
    return SQL_FIND_USER_ROLE_NAMES;
}

/** Permissões de um usuário, uma por linha (`code`). Mesma consulta da sessão. Parâmetros: [user_id] */
function sqlGetUserPermissionCodes() {
    return SQL_FIND_USER_PERMISSION_CODES;
}

/** Parâmetros: [user, password, name, registration, branch_code, ad_status, administrator, table_protheus, created_by, updated_by] */
function sqlInsertUser() {
    return `
        INSERT INTO _user
            (user, password, name, registration, branch_code, ad_status, administrator, table_protheus, created_by, updated_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `;
}

/** Parâmetros: [name, registration, branch_code, ad_status, administrator, table_protheus, updated_by, id] */
function sqlUpdateUser() {
    return `
        UPDATE _user
        SET
            name           = ?,
            registration   = ?,
            branch_code    = ?,
            ad_status      = ?,
            administrator  = ?,
            table_protheus = ?,
            updated_by     = ?
        WHERE id = ?
    `;
}

/** Parâmetros: [password_hash, updated_by, id] */
function sqlUpdateUserPassword() {
    return `UPDATE _user SET password = ?, updated_by = ? WHERE id = ?`;
}

/**
 * Constrói um UPDATE dinâmico para PATCH de usuário.
 * Parâmetros na ordem: [...fieldValues, updated_by, id]
 * @param {string[]} fieldNames
 */
function sqlPatchUser(fieldNames) {
    const setClauses = fieldNames.map(f => `${f} = ?`).join(', ');
    return `UPDATE _user SET ${setClauses}, updated_by = ? WHERE id = ?`;
}

/** Desativa um usuário (soft-delete: ad_status = 'delete'). Parâmetros: [updated_by, id] */
function sqlDeactivateUser() {
    return `UPDATE _user SET ad_status = 'delete', updated_by = ? WHERE id = ?`;
}

// ─── Papéis (Roles) ────────────────────────────────────────────────────────────

/**
 * `SYSTEM_OWNER` não aparece nas listas da API nem é atribuído por ela — só
 * pelo banco. Papel que tem a permissão some do catálogo de papéis.
 */
const OWNER_PERMISSION_CODE = 'SYSTEM_OWNER';

const NOT_OWNER_ROLE = `
    NOT EXISTS (
        SELECT 1
        FROM _role_permissions orp
        JOIN _permissions      op ON op.id = orp.permission_id
        WHERE orp.role_id = r.id AND op.code = '${OWNER_PERMISSION_CODE}'
    )
`;

/** Papéis, sem as permissões (vêm de `sqlGetRolePermissionPairs`). Fora o de dono. */
function sqlGetRoles() {
    return `
        SELECT
            r.id,
            r.name,
            r.description
        FROM _roles r
        WHERE ${NOT_OWNER_ROLE}
        ORDER BY r.name
    `;
}

/**
 * Pares (papel, código) de todos os papéis da lista. O MESMO filtro de dono
 * da lista de papéis: as permissões do papel dono (inclusive `SYSTEM_OWNER`)
 * nem saem do banco.
 */
function sqlGetRolePermissionPairs() {
    return `
        SELECT DISTINCT r.id AS role_id, p.code
          FROM _roles r
          JOIN _role_permissions rp ON rp.role_id = r.id
          JOIN _permissions      p  ON p.id       = rp.permission_id
         WHERE ${NOT_OWNER_ROLE}
         ORDER BY r.id, p.code
    `;
}

/** Linha de um papel, sem as permissões. Parâmetros: [id] */
function sqlGetRoleById() {
    return `
        SELECT
            r.id,
            r.name,
            r.description
        FROM _roles r
        WHERE r.id = ?
    `;
}

/** Pares (papel, código) de um papel. Parâmetros: [role_id] */
function sqlGetRolePermissionPairsByRole() {
    return `
        SELECT DISTINCT rp.role_id, p.code
          FROM _role_permissions rp
          JOIN _permissions p ON p.id = rp.permission_id
         WHERE rp.role_id = ?
         ORDER BY rp.role_id, p.code
    `;
}

/** Parâmetros: [name, description] */
function sqlInsertRole() {
    return `INSERT INTO _roles (name, description) VALUES (?, ?)`;
}

/** Desfazer a exclusão de um papel: volta com o mesmo id. Parâmetros: [id, name, description] */
function sqlInsertRoleWithId() {
    return `INSERT INTO _roles (id, name, description) VALUES (?, ?, ?)`;
}

/** Parâmetros: [name, description, id] */
function sqlUpdateRole() {
    return `UPDATE _roles SET name = ?, description = ? WHERE id = ?`;
}

/** Parâmetros: [id] */
function sqlDeleteRole() {
    return `DELETE FROM _roles WHERE id = ?`;
}

/** Parâmetros: [role_id] */
function sqlCountUsersByRole() {
    return `SELECT COUNT(*) AS total FROM _user_roles WHERE role_id = ?`;
}

// ─── Permissões ────────────────────────────────────────────────────────────────

function sqlGetPermissions() {
    return `SELECT id, code, description FROM _permissions WHERE code <> '${OWNER_PERMISSION_CODE}' ORDER BY code`;
}

/** Parâmetros: [id] */
function sqlGetPermissionById() {
    return `SELECT id, code, description FROM _permissions WHERE id = ?`;
}

/** Parâmetros: [code, description] */
function sqlInsertPermission() {
    return `INSERT INTO _permissions (code, description) VALUES (?, ?)`;
}

/** Desfazer a exclusão de uma permissão: volta com o mesmo id. Parâmetros: [id, code, description] */
function sqlInsertPermissionWithId() {
    return `INSERT INTO _permissions (id, code, description) VALUES (?, ?, ?)`;
}

/** Parâmetros: [code, description, id] */
function sqlUpdatePermission() {
    return `UPDATE _permissions SET code = ?, description = ? WHERE id = ?`;
}

/** Parâmetros: [id] */
function sqlDeletePermission() {
    return `DELETE FROM _permissions WHERE id = ?`;
}

/** Parâmetros: [permission_id] */
function sqlCountRolesByPermission() {
    return `SELECT COUNT(*) AS total FROM _role_permissions WHERE permission_id = ?`;
}

// ─── Vínculos Usuário ↔ Papel ──────────────────────────────────────────────────

/** Parâmetros: [user_id] */
function sqlGetUserRoles() {
    return `
        SELECT r.id, r.name, r.description
        FROM _user_roles ur
        JOIN _roles r ON r.id = ur.role_id
        WHERE ur.user_id = ?
        ORDER BY r.name
    `;
}

/** Parâmetros: [user_id, role_id] */
function sqlInsertUserRole() {
    return `INSERT IGNORE INTO _user_roles (user_id, role_id) VALUES (?, ?)`;
}

/** Parâmetros: [user_id, role_id] */
function sqlDeleteUserRole() {
    return `DELETE FROM _user_roles WHERE user_id = ? AND role_id = ?`;
}

/** Parâmetros: [user_id] */
function sqlDeleteAllUserRoles() {
    return `DELETE FROM _user_roles WHERE user_id = ?`;
}

// ─── Vínculos Papel ↔ Permissão ────────────────────────────────────────────────

/** Parâmetros: [role_id] */
function sqlGetRolePermissions() {
    return `
        SELECT p.id, p.code, p.description
        FROM _role_permissions rp
        JOIN _permissions p ON p.id = rp.permission_id
        WHERE rp.role_id = ?
        ORDER BY p.code
    `;
}

/** Parâmetros: [role_id, permission_id] */
function sqlInsertRolePermission() {
    return `INSERT IGNORE INTO _role_permissions (role_id, permission_id) VALUES (?, ?)`;
}

/** Parâmetros: [role_id, permission_id] */
function sqlDeleteRolePermission() {
    return `DELETE FROM _role_permissions WHERE role_id = ? AND permission_id = ?`;
}

/** Parâmetros: [role_id] */
function sqlDeleteAllRolePermissions() {
    return `DELETE FROM _role_permissions WHERE role_id = ?`;
}

// ─── Aplicações ────────────────────────────────────────────────────────────────

function sqlGetApplications() {
    return `
        SELECT id, description, full_description, version
        FROM _application
        ORDER BY description
    `;
}

/** Parâmetros: [user_id] */
function sqlGetUserApplications() {
    return `
        SELECT
            a.id,
            a.description,
            a.full_description,
            a.version,
            aa.session_date,
            aa.expiration_date
        FROM _application_access aa
        JOIN _application a ON a.id = aa.application_id
        WHERE aa.user_id = ?
        ORDER BY a.description
    `;
}

/** Parâmetros: [application_id, user_id] */
function sqlInsertUserApplication() {
    return `INSERT IGNORE INTO _application_access (application_id, user_id) VALUES (?, ?)`;
}

/** Parâmetros: [user_id, application_id] */
function sqlDeleteUserApplication() {
    return `DELETE FROM _application_access WHERE user_id = ? AND application_id = ?`;
}

// ─── Conferência de ids ────────────────────────────────────────────────────────

/** `?, ?, ?` para `IN (...)` com `execute()`, que não expande lista. */
const placeholders = (count) => Array(count).fill('?').join(', ');

/** Parâmetros: [...role_ids] */
function sqlFindExistingRoleIds(count) {
    return `SELECT id FROM _roles WHERE id IN (${placeholders(count)})`;
}

/** Parâmetros: [...application_ids] */
function sqlFindExistingApplicationIds(count) {
    return `SELECT id FROM _application WHERE id IN (${placeholders(count)})`;
}

module.exports = {
    // Usuários
    PATCH_USER_FIELDS,
    sqlGetUsers,
    sqlGetUserRolePairs,
    sqlGetUserById,
    sqlGetUserRoleNames,
    sqlGetUserPermissionCodes,
    sqlInsertUser,
    sqlUpdateUser,
    sqlUpdateUserPassword,
    sqlPatchUser,
    sqlDeactivateUser,
    // Roles
    sqlGetRoles,
    sqlGetRolePermissionPairs,
    sqlGetRoleById,
    sqlGetRolePermissionPairsByRole,
    sqlInsertRole,
    sqlInsertRoleWithId,
    sqlUpdateRole,
    sqlDeleteRole,
    sqlCountUsersByRole,
    // Permissões
    sqlGetPermissions,
    sqlGetPermissionById,
    sqlInsertPermission,
    sqlInsertPermissionWithId,
    sqlUpdatePermission,
    sqlDeletePermission,
    sqlCountRolesByPermission,
    // Vínculos usuário ↔ papel
    sqlGetUserRoles,
    sqlInsertUserRole,
    sqlDeleteUserRole,
    sqlDeleteAllUserRoles,
    // Vínculos papel ↔ permissão
    sqlGetRolePermissions,
    sqlInsertRolePermission,
    sqlDeleteRolePermission,
    sqlDeleteAllRolePermissions,
    // Aplicações
    sqlGetApplications,
    sqlGetUserApplications,
    sqlInsertUserApplication,
    sqlDeleteUserApplication,
    // Conferência de ids
    sqlFindExistingRoleIds,
    sqlFindExistingApplicationIds
};
