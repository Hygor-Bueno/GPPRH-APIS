'use strict';

/**
 * @fileoverview Adapter MySQL da fila de análises do ACPP (`acpp_reports`,
 * banco global). DDL: `repositories/mysql/acpp-reports.sql`.
 *
 * Nenhuma mensagem crua do MySQL sai daqui: o `AppError` leva o detalhe e o
 * `error.middleware` decide o que a tela vê.
 *
 * @module modules/global/infrastructure/acpp/mysql-report-job.repository
 */

const { poolGlobal } = require('../../../../config/mysql');
const { AppError } = require('../../../../errors/app.error');
const { ReportJobRepositoryPort } = require('../../application/acpp/report/ports/report-job-repository.port');
const Q = require('../../repositories/mysql/acpp-report.queries');

async function query(sql, params = []) {
    try {
        const [result] = await poolGlobal.query(sql, params);
        return result;
    } catch (error) {
        throw new AppError('Erro ao acessar a fila de análises.', 500, { code: 'ACPP_REPORT_DB_ERROR', details: error.message });
    }
}

/** Colunas JSON chegam como objeto (mysql2) ou texto, conforme a versão do servidor. */
function parseJson(value, fallback) {
    if (value === null || value === undefined) return fallback;
    if (typeof value !== 'string') return value;
    try { return JSON.parse(value); } catch { return fallback; }
}

function mapRow(row) {
    if (!row) return null;
    return {
        ...row, request: parseJson(row.request, {}), warnings: parseJson(row.warnings, []), summary: parseJson(row.summary, null),
    };
}

class MysqlReportJobRepository extends ReportJobRepositoryPort {
    async create(job) {
        const result = await query(Q.SQL_INSERT_REPORT, [
            job.kind, job.requestedBy, job.requestedByName, JSON.stringify(job.params), JSON.stringify(job.request),
            job.filtersLabel || null, job.p1?.start ?? null, job.p1?.end ?? null, job.p2.start, job.p2.end, job.message,
        ]);
        return Number(result.insertId);
    }

    async countActiveByUser(userId) {
        const [row] = await query(Q.SQL_COUNT_ACTIVE_BY_USER, [userId]);
        return Number(row?.total || 0);
    }

    async list(limit) {
        return (await query(Q.SQL_LIST_REPORTS, [limit])).map(mapRow);
    }

    async queuedIds() {
        return (await query(Q.SQL_QUEUED_IDS)).map(r => Number(r.id));
    }

    async findById(id) {
        const [row] = await query(Q.SQL_FIND_REPORT, [id]);
        return mapRow(row);
    }

    async recentDurations(kind, limit) {
        return (await query(Q.SQL_RECENT_DURATIONS, [kind, limit])).map(r => Number(r.seconds));
    }

    async cancelQueued(id, message) {
        return (await query(Q.SQL_CANCEL_QUEUED, [message, id])).affectedRows > 0;
    }

    async requestCancel(id, message) {
        return (await query(Q.SQL_REQUEST_CANCEL, [message, id])).affectedRows > 0;
    }

    async interruptRunning(message) {
        return (await query(Q.SQL_INTERRUPT_RUNNING, [message])).affectedRows;
    }

    async nextQueued() {
        const [row] = await query(Q.SQL_NEXT_QUEUED);
        return mapRow(row);
    }

    async claim(id, message) {
        return (await query(Q.SQL_CLAIM, [message, id])).affectedRows > 0;
    }

    async setMessage(id, message) {
        await query(Q.SQL_SET_MESSAGE, [String(message).slice(0, 500), id]);
    }

    async isCancelRequested(id) {
        const [row] = await query(Q.SQL_CANCEL_REQUESTED, [id]);
        return Number(row?.cancel_requested) === 1;
    }

    async finishDone(id, { message, margin0, margin1, summary = null, xlsxFileId, pdfFileId, warnings }) {
        await query(Q.SQL_FINISH_DONE, [
            message, margin0, margin1, summary === null ? null : JSON.stringify(summary),
            xlsxFileId, pdfFileId, JSON.stringify(warnings || []), id,
        ]);
    }

    async finish(id, status, message, errorDetail = null) {
        await query(Q.SQL_FINISH, [status, String(message).slice(0, 500), errorDetail ? String(errorDetail).slice(0, 1000) : null, id]);
    }

    // ─── migração ────────────────────────────────────────────────────────────

    async listLegacyFiles() {
        return query(Q.SQL_LEGACY_FILE_ROWS);
    }

    async setFileIds(id, xlsxFileId, pdfFileId) {
        return (await query(Q.SQL_SET_FILE_IDS, [xlsxFileId, pdfFileId, id])).affectedRows > 0;
    }
}

module.exports = { MysqlReportJobRepository };
