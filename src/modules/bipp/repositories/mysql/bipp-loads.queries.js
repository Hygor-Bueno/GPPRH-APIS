'use strict';

/**
 * @fileoverview SQL das cargas do ETL (`bipp_loads`, `bipp_load_runs`,
 * `bipp_load_agent`, banco global). DDL: `bipp-loads.sql`.
 *
 * Datas saem como TEXTO no relógio do MySQL ('YYYY-MM-DD HH:MM:SS'): é o mesmo
 * relógio do agendador, e assim nenhum fuso do container mexe nelas no caminho.
 *
 * @module modules/bipp/repositories/mysql/bipp-loads.queries
 */

const DT = (column) => `DATE_FORMAT(${column}, '%Y-%m-%d %H:%i:%s')`;

const SQL_NOW = `SELECT ${DT('NOW()')} AS now`;

const SQL_LIST_LOADS = `
    SELECT l.code, l.name, l.source, l.enabled, l.run_at, l.refresh_days, l.sort_order,
           ${DT('l.updated_at')} AS updated_at, u.name AS updated_by_name
      FROM bipp_loads l
      LEFT JOIN _user u ON u.id = l.updated_by
     ORDER BY l.sort_order, l.code`;

const SQL_FIND_LOAD = `
    SELECT code, name, enabled, run_at, refresh_days FROM bipp_loads WHERE code = ?`;

const RUN_COLUMNS = `
    r.id, r.load_code, r.trigger_type, r.status, r.requested_by, u.name AS requested_by_name,
    ${DT('r.requested_at')} AS requested_at, ${DT('r.started_at')} AS started_at,
    ${DT('r.finished_at')} AS finished_at,
    CASE WHEN r.started_at IS NULL THEN NULL
         ELSE TIMESTAMPDIFF(SECOND, r.started_at, COALESCE(r.finished_at, NOW())) END AS seconds,
    TIMESTAMPDIFF(SECOND, r.finished_at, NOW()) AS age_seconds,
    r.rows_json, r.error_message, COALESCE(CHAR_LENGTH(r.log_text), 0) AS log_size`;

/**
 * Última execução de cada carga, a última que deu certo e a que está na fila/rodando.
 * "Última" conta como o agendador conta: agendada mesmo cancelada (pulou o dia),
 * manual só se não foi cancelada.
 */
const SQL_LAST_RUNS = `
    SELECT 'last' AS kind, ${RUN_COLUMNS}
      FROM bipp_load_runs r LEFT JOIN _user u ON u.id = r.requested_by
     WHERE r.id IN (SELECT MAX(id) FROM bipp_load_runs
                     WHERE trigger_type = 'schedule' OR status <> 'cancelled' GROUP BY load_code)
    UNION ALL
    SELECT 'last_ok' AS kind, ${RUN_COLUMNS}
      FROM bipp_load_runs r LEFT JOIN _user u ON u.id = r.requested_by
     WHERE r.id IN (SELECT MAX(id) FROM bipp_load_runs WHERE status = 'ok' GROUP BY load_code)
    UNION ALL
    SELECT 'active' AS kind, ${RUN_COLUMNS}
      FROM bipp_load_runs r LEFT JOIN _user u ON u.id = r.requested_by
     WHERE r.status IN ('queued', 'running')`;

/** Execuções de um dia (pedidas nele), mais novas primeiro; `?` = data, carga ou NULL. */
const SQL_LIST_RUNS_OF_DAY = `
    SELECT ${RUN_COLUMNS}
      FROM bipp_load_runs r LEFT JOIN _user u ON u.id = r.requested_by
     WHERE r.requested_at >= ? AND r.requested_at < ? + INTERVAL 1 DAY
       AND (? IS NULL OR r.load_code = ?)
     ORDER BY r.id DESC
     LIMIT 200`;

const SQL_FIND_RUN_LOG = `
    SELECT r.id, r.load_code, r.status, r.log_text FROM bipp_load_runs r WHERE r.id = ?`;

const SQL_AGENT = `
    SELECT ${DT('last_seen')} AS last_seen, host, TIMESTAMPDIFF(SECOND, last_seen, NOW()) AS age_seconds
      FROM bipp_load_agent WHERE id = 1`;

/** Campos editáveis pela tela (o use case escolhe quais entram no SET). */
const LOAD_FIELDS = ['enabled', 'run_at', 'refresh_days'];

function sqlUpdateLoad(fields) {
    const sets = fields.map(field => `${field} = ?`).join(', ');
    return `UPDATE bipp_loads SET ${sets}, updated_by = ?, updated_at = NOW() WHERE code = ?`;
}

/** "Rodar agora": só entra se a carga não tiver execução na fila nem rodando. */
const SQL_QUEUE_MANUAL = `
    INSERT INTO bipp_load_runs (load_code, trigger_type, status, requested_by, requested_at)
    SELECT ?, 'manual', 'queued', ?, NOW() FROM DUAL
     WHERE NOT EXISTS (
        SELECT 1 FROM bipp_load_runs WHERE load_code = ? AND status IN ('queued', 'running'))`;

/** Cancela só o que ainda não começou: carga rodando não é interrompida pela tela. */
const SQL_CANCEL_QUEUED = `
    UPDATE bipp_load_runs
       SET status = 'cancelled', finished_at = NOW(),
           error_message = CONCAT('Cancelada na tela por ',
               COALESCE((SELECT name FROM _user WHERE id = ?), 'um administrador'), '.')
     WHERE id = ? AND status = 'queued'`;

module.exports = {
    SQL_NOW, SQL_LIST_LOADS, SQL_FIND_LOAD, SQL_LAST_RUNS, SQL_LIST_RUNS_OF_DAY, SQL_FIND_RUN_LOG,
    SQL_AGENT, LOAD_FIELDS, sqlUpdateLoad, SQL_QUEUE_MANUAL, SQL_CANCEL_QUEUED,
};
