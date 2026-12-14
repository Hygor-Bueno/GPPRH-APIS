'use strict';

/**
 * @fileoverview Porta da fila de análises do ACPP (`acpp_reports`).
 * Implementação: `infrastructure/acpp/mysql-report-job.repository`.
 *
 * @module modules/global/application/acpp/report/ports/report-job-repository.port
 */

/* eslint-disable no-unused-vars */
class ReportJobRepositoryPort {
    // ─── API ─────────────────────────────────────────────────────────────────
    /** @returns {Promise<number>} id */
    async create(job) { throw new Error('not implemented'); }
    /** @returns {Promise<number>} */
    async countActiveByUser(userId) { throw new Error('not implemented'); }
    /** @returns {Promise<object[]>} mais recentes primeiro */
    async list(limit) { throw new Error('not implemented'); }
    /** @returns {Promise<number[]>} ids na fila, em ordem */
    async queuedIds() { throw new Error('not implemented'); }
    /** @returns {Promise<object|null>} */
    async findById(id) { throw new Error('not implemented'); }
    /** @returns {Promise<number[]>} segundos das últimas concluídas */
    async recentDurations(kind, limit) { throw new Error('not implemented'); }
    /** @returns {Promise<boolean>} */
    async cancelQueued(id, message) { throw new Error('not implemented'); }
    /** @returns {Promise<boolean>} */
    async requestCancel(id, message) { throw new Error('not implemented'); }

    // ─── worker ──────────────────────────────────────────────────────────────
    /** @returns {Promise<number>} quantas estavam `running` sem dono */
    async interruptRunning(message) { throw new Error('not implemented'); }
    /** @returns {Promise<object|null>} */
    async nextQueued() { throw new Error('not implemented'); }
    /** @returns {Promise<boolean>} */
    async claim(id, message) { throw new Error('not implemented'); }
    async setMessage(id, message) { throw new Error('not implemented'); }
    /** @returns {Promise<boolean>} */
    async isCancelRequested(id) { throw new Error('not implemented'); }
    /** @param {{ message, margin0, margin1, summary?: object|null, xlsxFileId: number, pdfFileId: number, warnings }} result */
    async finishDone(id, result) { throw new Error('not implemented'); }
    async finish(id, status, message, errorDetail) { throw new Error('not implemented'); }

    // ─── migração (scripts/acpp-migrate-report-files.js) ─────────────────────
    /** @returns {Promise<{id, requested_by, xlsx_file, pdf_file}[]>} prontas sem `_files` */
    async listLegacyFiles() { throw new Error('not implemented'); }
    /** @returns {Promise<boolean>} */
    async setFileIds(id, xlsxFileId, pdfFileId) { throw new Error('not implemented'); }
}

module.exports = { ReportJobRepositoryPort };
