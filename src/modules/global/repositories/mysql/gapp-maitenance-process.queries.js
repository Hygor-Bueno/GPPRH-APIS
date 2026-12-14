/**
 * @fileoverview Consultas SQL puras dos processos de manutenção (GAPP). Sem I/O.
 *
 * A listagem e o detalhe trazem os dados que identificam o ativo pelo tipo:
 * placa (veículo), IMEI (smartphone), linha (cartão SIM) e, nos demais, o
 * identificador principal (`gapp_active_identifiers`). O tipo segue a mesma
 * regra dos termos (`ASSET_TYPE_SQL`, aliases a / v / sp / sm).
 *
 * @module modules/global/repositories/mysql/gapp-maitenance-process.queries
 */

const { ASSET_TYPE_SQL } = require('./gapp-asset-term.queries');

// Identificador do ativo: o principal; sem principal, o mais antigo.
const IDENTIFIER_SQL = `(
    SELECT i.identifier_value FROM global.gapp_active_identifiers i
    WHERE i.active_id_fk = a.active_id
    ORDER BY i.is_primary DESC, i.created_at, i.identifier_id
    LIMIT 1
)`;

const PROCESS_COLUMNS = `
    p.*,
    a.brand, a.model, ac.desc_active_class,
    ${ASSET_TYPE_SQL} AS asset_type,
    v.license_plates, sp.imei_1, sp.imei_2, sm.number AS sim_number,
    ${IDENTIFIER_SQL} AS identifier_value
`;

// Complementos 1:1 com o ativo, como nos termos.
const PROCESS_FROM = `
    FROM global.gapp_maintenance_process p
    JOIN global.gapp_active a ON a.active_id = p.active_id_fk
    LEFT JOIN global.gapp_active_class ac ON ac.id_active_class = a.id_active_class_fk
    LEFT JOIN global.gapp_vehicle v ON v.active_id_fk = a.active_id
    LEFT JOIN global.gapp_smartphone sp ON sp.active_id_fk = a.active_id
    LEFT JOIN global.gapp_sim sm ON sm.active_id_fk = a.active_id
`;

const like = value => `%${value}%`;

/*
 * Filtros pelos dados do ativo (parte do valor) e pela data de abertura.
 * `date_end` é inclusivo: pega o dia inteiro. O número de série vale para
 * smartphone, chip e os identificadores do tipo SERIAL dos demais ativos.
 */
const PROCESS_FILTER_CLAUSES = {
    license_plates: { clause: 'v.license_plates LIKE ?', params: value => [like(value)] },
    imei: { clause: '(sp.imei_1 LIKE ? OR sp.imei_2 LIKE ?)', params: value => [like(value), like(value)] },
    serial_number: {
        clause: `(sp.serial_number LIKE ? OR sm.serial_number LIKE ?
              OR EXISTS (SELECT 1 FROM global.gapp_active_identifiers si
                          WHERE si.active_id_fk = a.active_id AND si.identifier_type = 'SERIAL' AND si.identifier_value LIKE ?))`,
        params: value => [like(value), like(value), like(value)],
    },
    date_start: { clause: 'p.created_at >= ?', params: value => [value] },
    date_end: { clause: 'p.created_at < DATE_ADD(?, INTERVAL 1 DAY)', params: value => [value] },
    status_process: { clause: 'p.status_process = ?', params: value => [Number(value)] },
};

/** WHERE dos filtros informados (vazios são ignorados). */
function buildProcessFilters(filters = {}) {
    const conditions = [];
    const params = [];
    for (const [key, { clause, params: build }] of Object.entries(PROCESS_FILTER_CLAUSES)) {
        const value = filters[key];
        if (value == null || String(value).trim() === '') continue;
        conditions.push(clause);
        params.push(...build(String(value).trim()));
    }
    return { where: conditions.length ? `WHERE ${conditions.join(' AND ')}` : '', params };
}

/** Listagem: em andamento (0), depois finalizados (1) e cancelados (2); dentro de cada um, os mais recentes no topo. */
function sqlListMaintenanceProcess(filters = {}) {
    const { where, params } = buildProcessFilters(filters);
    const sql = `
        SELECT ${PROCESS_COLUMNS}
        ${PROCESS_FROM}
        ${where}
        ORDER BY p.status_process, p.maint_process_id DESC
    `;
    return { sql, params };
}

/**
 * Um processo, com o que o detalhe mostra a mais do ativo: série, local
 * (setor do cadastro), ciclo de vida e condição. Params: [maint_process_id]
 */
function sqlGetMaintenanceProcessById() {
    return `
        SELECT ${PROCESS_COLUMNS},
            sp.serial_number AS phone_serial_number, sm.serial_number AS sim_serial_number,
            a.lifecycle_status, a.asset_condition, dep.dep_name AS location_name
        ${PROCESS_FROM}
        LEFT JOIN global.gapp_departaments dep ON dep.dep_id = a.used_in
        WHERE p.maint_process_id = ?
    `;
}

/**
 * Quem está com o ativo agora: vínculos ativos (`status_term = 1`), o mais
 * recente primeiro. Vale para qualquer tipo; um ativo pode ter mais de um.
 * Params: [active_id]
 */
function sqlListActiveHolders() {
    return `
        SELECT asset_term_id, reponsible_name, reponsible_registration, created_at,
            (file_id_fk IS NULL) AS awaiting_term
        FROM global.gapp_asset_term
        WHERE active_id_fk = ? AND status_term = 1
        ORDER BY created_at DESC, asset_term_id DESC
    `;
}

const SQL_VIEW_MAITENANCE_LOGS_BY_ID = `SELECT * FROM global.gapp_maintenance_process_logs WHERE maint_process_id_fk = ?`;

const SQL_CREATE_MAITENANCE = `INSERT INTO global.gapp_maintenance_process (active_id_fk, status_process ) VALUES (?, ?);`;

const SQL_UPDATE_MAITENANCE = `UPDATE global.gapp_maintenance_process SET status_process = ? WHERE maint_process_id = ?`;

/**
 * Status: 0 em andamento · 1 finalizado · 2 cancelado. Só cancela o que está
 * em andamento (a condição no WHERE vale também com duas instâncias da API).
 * Params: [maint_process_id]
 */
const SQL_CANCEL_MAITENANCE = `UPDATE global.gapp_maintenance_process SET status_process = 2 WHERE maint_process_id = ? AND status_process = 0`;

const SQL_CREATE_MAITENANCE_LOGS = `INSERT INTO global.gapp_maintenance_process_logs (	maint_process_id_fk, date, description) VALUES (?, ?, ?)`;

const SQL_UPDATE_MAITENANCE_LOGS = `UPDATE global.gapp_maintenance_process_logs SET date = ?, description = ? WHERE process_log_id = ?`;

module.exports = {
    SQL_CREATE_MAITENANCE,
    SQL_CREATE_MAITENANCE_LOGS,
    SQL_UPDATE_MAITENANCE,
    SQL_CANCEL_MAITENANCE,
    SQL_UPDATE_MAITENANCE_LOGS,
    SQL_VIEW_MAITENANCE_LOGS_BY_ID,
    sqlListMaintenanceProcess,
    sqlGetMaintenanceProcessById,
    sqlListActiveHolders,
};
