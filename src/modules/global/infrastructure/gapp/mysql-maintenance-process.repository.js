const { poolGlobal } = require("../../../../config/mysql");
const { AppError } = require("../../../../errors/app.error");
const { MaintenanceProcessRepositoryPorts } = require("../../application/gapp/maintenance-process/ports/maitenance-process.repository-ports");
const {
    SQL_CREATE_MAITENANCE, SQL_CREATE_MAITENANCE_LOGS, SQL_UPDATE_MAITENANCE, SQL_UPDATE_MAITENANCE_LOGS, SQL_VIEW_MAITENANCE_LOGS_BY_ID,
    SQL_CANCEL_MAITENANCE,
    sqlListMaintenanceProcess, sqlGetMaintenanceProcessById, sqlListActiveHolders,
} = require("../../repositories/mysql/gapp-maitenance-process.queries");

class MysqlMaintenanceProcessReposiroty extends MaintenanceProcessRepositoryPorts {
    /** @private */
    async _query(sql, params = []) {
        try {
            return await poolGlobal.query(sql, params);
        } catch (error) {
            if (error instanceof AppError) throw error;
            throw new AppError(error.message || 'Erro ao acessar o banco de dados.', 500, {
                code: 'GAPP_STORE_MYSQL_ERROR',
                details: error
            });
        }
    }

    /** Processos com os dados do ativo; `filters` já normalizados pelo use case. */
    async listMaintenanceProcess(filters = {}) {
        const { sql, params } = sqlListMaintenanceProcess(filters);
        const [rows] = await this._query(sql, params);
        return rows;
    }

    /** O processo pedido (não o primeiro da lista), o histórico e quem está com o ativo; `null` se não existir. */
    async listMaintenanceProcessById(id) {
        const [[process]] = await this._query(sqlGetMaintenanceProcessById(), [id]);
        if (!process) return null;
        const [[logs], [holders]] = await Promise.all([
            this._query(SQL_VIEW_MAITENANCE_LOGS_BY_ID, [id]),
            this._query(sqlListActiveHolders(), [process.active_id_fk]),
        ]);
        return { ...process, process_logs: logs, holders };
    }

    async createMaitenanceProcess(payload) {
        const [result] = await this._query(SQL_CREATE_MAITENANCE, [payload.active_id_fk, payload.status_process]);
        return { maint_process_id: result.insertId };
    }

    async createMaitenanceProcessLogs(payload) {
        const [result] = await this._query(SQL_CREATE_MAITENANCE_LOGS, [payload.maint_process_id_fk, payload.date, payload.description]);
        return { maint_process_logs_id: result.insertId };
    }

    async updateMaitenanceProcess(payload, id) {
        const [result] = await this._query(SQL_UPDATE_MAITENANCE, [payload.status_process, id]);
        return { maint_process_id: id };
    }

    /** Em andamento → cancelado (2). @returns {Promise<{ updated: number }>} 0 = não estava em andamento */
    async cancelMaintenanceProcess(id) {
        const [result] = await this._query(SQL_CANCEL_MAITENANCE, [id]);
        return { updated: result.affectedRows };
    }

    async updateMaitenanceProcessLogs(payload, id) {
        const [result] = await this._query(SQL_UPDATE_MAITENANCE_LOGS, [payload.date, payload.description, id]);
        return { maint_process_logs_id: id };
    }
}

module.exports = { MysqlMaintenanceProcessReposiroty }