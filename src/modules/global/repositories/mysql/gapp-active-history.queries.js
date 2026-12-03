/**
 * @fileoverview SQL do histórico do ativo GAPP (`gapp_active_history`, só
 * INSERT, alimentado por triggers). DDL: gapp-movimentacao-v2.sql (fora do repo).
 *
 * @module modules/global/repositories/mysql/gapp-active-history.queries
 */

/** O ativo é do grupo? Params: [active_id, work_group_fk]. */
function sqlActiveInGroup() {
    return 'SELECT active_id FROM global.gapp_active WHERE active_id = ? AND work_group_fk = ?';
}

/**
 * Eventos do mais novo para o mais antigo, em partes: `before` (history_id)
 * traz só os mais antigos que ele. Params: [active_id, before|null, before|null, limit].
 */
function sqlListHistory() {
    return `SELECT h.history_id, h.event_type, h.ref_table, h.ref_id, h.changes, h.change_source,
                   h.actor_user_id, u.name AS actor_name, h.created_at
              FROM global.gapp_active_history h
              LEFT JOIN global._user u ON u.id = h.actor_user_id
             WHERE h.active_id_fk = ? AND (? IS NULL OR h.history_id < ?)
             ORDER BY h.history_id DESC
             LIMIT ?`;
}

const sqlUnitNames = () => 'SELECT unit_id AS id, unit_name AS name FROM global.gapp_units WHERE unit_id IN (?)';
const sqlDepartmentNames = () => `
    SELECT d.dep_id AS id, CONCAT_WS(' > ', u.unit_name, d.dep_name) AS name
      FROM global.gapp_departaments d LEFT JOIN global.gapp_units u ON u.unit_id = d.unit_id_fk
     WHERE d.dep_id IN (?)`;
const sqlReasonNames = () => 'SELECT reason_id AS id, description AS name FROM global.gapp_movement_reason WHERE reason_id IN (?)';
const sqlClassNames = () => 'SELECT id_active_class AS id, desc_active_class AS name FROM global.gapp_active_class WHERE id_active_class IN (?)';

module.exports = { sqlActiveInGroup, sqlListHistory, sqlUnitNames, sqlDepartmentNames, sqlReasonNames, sqlClassNames };
