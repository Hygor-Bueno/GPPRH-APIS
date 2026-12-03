/**
 * @fileoverview Adapter MySQL — implementa `ActiveHistoryRepositoryPort`.
 * @module modules/global/infrastructure/gapp/mysql-active-history.repository
 */

const { poolGlobal } = require('../../../../config/mysql');
const { AppError } = require('../../../../errors/app.error');
const { ActiveHistoryRepositoryPort } = require('../../application/gapp/active-history/ports/active-history-repository.port');
const {
    sqlActiveInGroup, sqlListHistory, sqlUnitNames, sqlDepartmentNames, sqlReasonNames, sqlClassNames,
} = require('../../repositories/mysql/gapp-active-history.queries');

const NAME_QUERIES = { units: sqlUnitNames, departments: sqlDepartmentNames, reasons: sqlReasonNames, classes: sqlClassNames };

class MysqlActiveHistoryRepository extends ActiveHistoryRepositoryPort {
    /** @private */
    async _query(sql, params = []) {
        try {
            const [rows] = await poolGlobal.query(sql, params);
            return rows;
        } catch (error) {
            throw new AppError(error.message || 'Erro ao acessar o banco de dados.', 500, { code: 'GAPP_HISTORY_MYSQL_ERROR', details: error });
        }
    }

    async activeInGroup(activeId, workGroupFk) {
        return (await this._query(sqlActiveInGroup(), [activeId, workGroupFk])).length > 0;
    }

    async listByActive(activeId, limit, before = null) {
        return this._query(sqlListHistory(), [activeId, before, before, limit]);
    }

    async findNames(ids) {
        const names = {};
        for (const [group, query] of Object.entries(NAME_QUERIES)) {
            const rows = ids[group]?.length ? await this._query(query(), [ids[group]]) : [];
            names[group] = Object.fromEntries(rows.map(row => [row.id, row.name]));
        }
        return names;
    }
}

module.exports = { MysqlActiveHistoryRepository };
