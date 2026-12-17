'use strict';

/**
 * @fileoverview Adapter MySQL das cargas do ETL (banco global). DDL:
 * `repositories/mysql/bipp-loads.sql`.
 *
 * A API só lê e grava configuração e pedidos; quem roda a carga é o agendador
 * do ETL no servidor (`bipp-etl-agent`). Nenhuma mensagem crua do MySQL sai
 * daqui: o `AppError` leva o detalhe e o `error.middleware` decide o que a
 * tela vê.
 *
 * @module modules/bipp/infrastructure/mysql-bipp-loads.repository
 */

const { poolGlobal } = require('../../../config/mysql');
const { AppError } = require('../../../errors/app.error');
const Q = require('../repositories/mysql/bipp-loads.queries');

async function query(sql, params = []) {
    try {
        const [rows] = await poolGlobal.query(sql, params);
        return rows;
    } catch (error) {
        throw new AppError('Erro ao acessar as cargas do BIPP.', 500, { code: 'BIPP_LOADS_DB_ERROR', details: error.message });
    }
}

function parseRows(text) {
    if (!text) return null;
    try {
        return JSON.parse(text);
    } catch {
        return null;
    }
}

function mapRun(row) {
    return {
        id: Number(row.id),
        load_code: row.load_code,
        trigger: row.trigger_type,
        status: row.status,
        requested_by: row.requested_by_name || null,
        requested_at: row.requested_at,
        started_at: row.started_at,
        finished_at: row.finished_at,
        seconds: row.seconds == null ? null : Number(row.seconds),
        age_seconds: row.age_seconds == null ? null : Number(row.age_seconds),
        rows: parseRows(row.rows_json),
        error_message: row.error_message,
        log_size: Number(row.log_size) || 0,
    };
}

function mapLoad(row) {
    return {
        code: row.code,
        name: row.name,
        source: row.source,
        enabled: Boolean(row.enabled),
        run_at: row.run_at,
        refresh_days: row.refresh_days == null ? null : Number(row.refresh_days),
        updated_at: row.updated_at,
        updated_by: row.updated_by_name || null,
    };
}

class MysqlBippLoadsRepository {
    async now() {
        const [row] = await query(Q.SQL_NOW);
        return row.now;
    }

    async listLoads() {
        return (await query(Q.SQL_LIST_LOADS)).map(mapLoad);
    }

    async findLoad(code) {
        const [row] = await query(Q.SQL_FIND_LOAD, [code]);
        return row ? mapLoad(row) : null;
    }

    /** `[{ kind: 'last'|'last_ok'|'active', ...run }]` */
    async lastRuns() {
        return (await query(Q.SQL_LAST_RUNS)).map(row => ({ kind: row.kind, ...mapRun(row) }));
    }

    async agent() {
        const [row] = await query(Q.SQL_AGENT);
        return row ? { last_seen: row.last_seen, host: row.host, age_seconds: Number(row.age_seconds) } : null;
    }

    /** @param {string} date 'YYYY-MM-DD'  @param {string|null} loadCode */
    async listRunsOfDay(date, loadCode) {
        const code = loadCode || null;
        return (await query(Q.SQL_LIST_RUNS_OF_DAY, [date, date, code, code])).map(mapRun);
    }

    async findRunLog(id) {
        const [row] = await query(Q.SQL_FIND_RUN_LOG, [id]);
        return row ? { id: Number(row.id), load_code: row.load_code, status: row.status, log: row.log_text || '' } : null;
    }

    /** @param {Object} changes  só campos de `LOAD_FIELDS` */
    async updateLoad(code, changes, userId) {
        const fields = Q.LOAD_FIELDS.filter(field => changes[field] !== undefined);
        const values = fields.map(field => (field === 'enabled' ? (changes.enabled ? 1 : 0) : changes[field]));
        const result = await query(Q.sqlUpdateLoad(fields), [...values, userId ?? null, code]);
        return result.affectedRows > 0;
    }

    /** @returns {Promise<number|null>} id da execução, ou null se já havia uma na fila/rodando */
    async queueManual(code, userId) {
        const result = await query(Q.SQL_QUEUE_MANUAL, [code, userId ?? null, code]);
        return result.affectedRows > 0 ? Number(result.insertId) : null;
    }

    async cancelQueued(id, userId) {
        const result = await query(Q.SQL_CANCEL_QUEUED, [userId ?? null, id]);
        return result.affectedRows > 0;
    }
}

module.exports = { MysqlBippLoadsRepository };
