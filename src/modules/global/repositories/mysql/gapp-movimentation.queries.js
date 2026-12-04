/**
 * @fileoverview SQL da movimentação de ativo GAPP (v2) — qualquer tipo de
 * ativo, sempre no grupo de trabalho do usuário. Movimentação não se edita:
 * só se insere e se cancela. DDL: gapp-movimentacao-v2.sql (fora do repo).
 *
 * @module modules/global/repositories/mysql/gapp-movimentation.queries
 */

const MOVEMENT_COLUMNS = `
    mv.mov_id, mv.active_id_fk, mv.internal, mv.status_mov, mv.reason_id_fk,
    r.reason_code, r.description AS reason_description,
    mv.unit_id_fk, un.unit_name, mv.dep_id_fk, dep.dep_name,
    mv.origin_unit_id_fk, oun.unit_name AS origin_unit_name, mv.origin_dep_id_fk, odep.dep_name AS origin_dep_name,
    mv.lifecycle_status, mv.asset_condition, mv.destiny, mv.sale_value, mv.number_nf, mv.notes,
    mv.moved_at, mv.canceled_at, mv.cancel_reason, mv.user_id_fk, gu.name AS user_name,
    ac.brand, ac.model, ac.id_active_class_fk, cls.desc_active_class, vh.license_plates`;

const MOVEMENT_JOINS = `
    JOIN global.gapp_active ac ON ac.active_id = mv.active_id_fk
    LEFT JOIN global.gapp_movement_reason r ON r.reason_id = mv.reason_id_fk
    LEFT JOIN global.gapp_units un ON un.unit_id = mv.unit_id_fk
    LEFT JOIN global.gapp_departaments dep ON dep.dep_id = mv.dep_id_fk
    LEFT JOIN global.gapp_units oun ON oun.unit_id = mv.origin_unit_id_fk
    LEFT JOIN global.gapp_departaments odep ON odep.dep_id = mv.origin_dep_id_fk
    LEFT JOIN global.gapp_active_class cls ON cls.id_active_class = ac.id_active_class_fk
    LEFT JOIN global.gapp_user gu ON gu.user_id = mv.user_id_fk
    LEFT JOIN global.gapp_vehicle vh ON vh.active_id_fk = mv.active_id_fk`;

const FILTER_CLAUSES = {
    active_id_fk: 'mv.active_id_fk = ?',
    internal: 'mv.internal = ?',
    status_mov: 'mv.status_mov = ?',
    reason_id_fk: 'mv.reason_id_fk = ?',
};

/** `work_group_fk` vem sempre do usuário autenticado, nunca da query string. */
function sqlListMovements(filters = {}, workGroupFk) {
    const conditions = ['ac.work_group_fk = ?'];
    const params = [workGroupFk];
    for (const [key, clause] of Object.entries(FILTER_CLAUSES)) {
        if (filters[key] != null && filters[key] !== '') {
            conditions.push(clause);
            params.push(Number(filters[key]));
        }
    }
    const sql = `SELECT ${MOVEMENT_COLUMNS} FROM global.gapp_movimentation mv ${MOVEMENT_JOINS}
                  WHERE ${conditions.join(' AND ')}
                  ORDER BY mv.mov_id DESC LIMIT 1000`;
    return { sql, params };
}

/** Params: [mov_id, work_group_fk]. */
function sqlGetMovement() {
    return `SELECT ${MOVEMENT_COLUMNS} FROM global.gapp_movimentation mv ${MOVEMENT_JOINS}
             WHERE mv.mov_id = ? AND ac.work_group_fk = ?`;
}

function sqlListReasons() {
    return `SELECT reason_id, reason_code, description, applies_to, default_lifecycle, allowed_from
              FROM global.gapp_movement_reason WHERE is_active = 1 ORDER BY sort_order, description`;
}

function sqlGetReason() {
    return 'SELECT reason_id, reason_code, description, applies_to, default_lifecycle, allowed_from, is_active FROM global.gapp_movement_reason WHERE reason_id = ?';
}

function sqlGetDepartment() {
    return 'SELECT dep_id, dep_name, status_dep, unit_id_fk FROM global.gapp_departaments WHERE dep_id = ?';
}

// ─── Transação ─────────────────────────────────────────────────────

/** Trava o ativo do grupo. Params: [active_id, work_group_fk]. */
function sqlLockAsset() {
    return `SELECT active_id, used_in, status_active, lifecycle_status, asset_condition, work_group_fk
              FROM global.gapp_active WHERE active_id = ? AND work_group_fk = ? FOR UPDATE`;
}

/** Trava a movimentação do grupo. Params: [mov_id, work_group_fk]. */
function sqlLockMovement() {
    return `SELECT mv.* FROM global.gapp_movimentation mv
              JOIN global.gapp_active ac ON ac.active_id = mv.active_id_fk
             WHERE mv.mov_id = ? AND ac.work_group_fk = ? FOR UPDATE`;
}

/** Última movimentação efetivada (não cancelada) do ativo. Params: [active_id]. */
function sqlLatestMovementId() {
    return `SELECT MAX(mov_id) AS mov_id FROM global.gapp_movimentation
             WHERE active_id_fk = ? AND canceled_at IS NULL AND status_mov = 1`;
}

const INSERT_COLUMNS = [
    'active_id_fk', 'internal', 'status_mov', 'user_id_fk', 'reason_id_fk', 'notes',
    'unit_id_fk', 'dep_id_fk', 'origin_unit_id_fk', 'origin_dep_id_fk',
    'lifecycle_status', 'asset_condition', 'previous_lifecycle_status', 'previous_asset_condition', 'previous_status_active',
    'destiny', 'sale_value', 'number_nf',
];

function sqlInsertMovement() {
    return `INSERT INTO global.gapp_movimentation (${INSERT_COLUMNS.join(', ')})
            VALUES (${INSERT_COLUMNS.map(() => '?').join(', ')})`;
}

function buildInsertMovement(row) {
    return INSERT_COLUMNS.map(column => row[column] ?? null);
}

/** Params: [canceled_by_fk, cancel_reason, mov_id]. */
function sqlCancelMovement() {
    return `UPDATE global.gapp_movimentation
               SET status_mov = 0, canceled_at = NOW(), canceled_by_fk = ?, cancel_reason = ?
             WHERE mov_id = ? AND canceled_at IS NULL`;
}

const ASSET_FIELDS = ['used_in', 'status_active', 'lifecycle_status', 'asset_condition'];

/** UPDATE só dos campos presentes em `changes` (whitelist). */
function buildUpdateAsset(activeId, changes) {
    const fields = ASSET_FIELDS.filter(field => field in changes);
    return {
        sql: `UPDATE global.gapp_active SET ${fields.map(f => `${f} = ?`).join(', ')} WHERE active_id = ?`,
        params: [...fields.map(f => changes[f]), activeId],
    };
}

module.exports = {
    sqlListMovements, sqlGetMovement, sqlListReasons, sqlGetReason, sqlGetDepartment,
    sqlLockAsset, sqlLockMovement, sqlLatestMovementId,
    sqlInsertMovement, buildInsertMovement, sqlCancelMovement, buildUpdateAsset,
};
