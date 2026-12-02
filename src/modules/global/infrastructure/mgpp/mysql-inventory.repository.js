const { poolGlobal } = require('../../../../config/mysql');
const { oracleQuery } = require('../../../../config/oracle');
const { AppError } = require('../../../../errors/app.error');
const { MgppInventoryRepositoryPorts } = require("../../application/mgpp/inventory/ports/mgpp-inventory-repository-port")
const { OracleMgppRepositoryPort } = require("../../application/mgpp/ports/oracle-mgpp.repository.port")
const {
    sqlListInventory, sqlInsertInventory, sqlUpdateInventory,
    buildInsertInventory, buildUpdateInventory,
    sqlGetConfigs, sqlGetNumberReleasesForMonth, sqlCountInventoryRegistered,
    sqlValidateInventoryStatus } = require('../../repositories/mysql/mgpp-inventory.queries')

class MysqlInventoryRepository {
    /** @private */
    async _query(sql, params = []) {
        try {
            const req = await poolGlobal.query(sql, params);
            return req;
        } catch (error) {
            if (error instanceof AppError) throw error;
            throw new AppError(error.message || 'Erro ao acessar o banco de dados.', 500, {
                code: 'GAPP_ACTIVE_MYSQL_ERROR',
                details: error
            });
        }
    }

    async list(filter) {
        const { sql, params } = sqlListInventory(filter);
        const [rows] = await this._query(sql, params);
        const [[{ total }]] = await this._query(sqlCountInventoryRegistered())
        return { items: rows, total: total, page: Number(filter.page) || 1, limit: Number(filter.limit) || 20 };
    }

    async getConfigs(branch_code, costcenter_code) {
        const [rows] = await this._query(sqlGetConfigs(branch_code, costcenter_code));
        return rows[0]
    }

    async validateStatus(id) {
        const [rows] = await this._query(sqlValidateInventoryStatus(id));
        return rows[0].status_inventory
    }

    async getNumberReleasesForMonth(date, branch_code, costcenter_code) {
        const [rows] = await this._query(sqlGetNumberReleasesForMonth(date, branch_code, costcenter_code))
        return rows[0].quantity
    }

    async getCostCenterCetegory() {
        return await oracleQuery(
            `SELECT DISTINCT CATEGORIANIVEL1 as COSTCENTER_DESC, SEQCATEGORIANIVEL1 as COSTCENTER_CODE
                FROM CONSINCODW.DWV_CATEGORIA
                WHERE SEQCATEGORIANIVEL1 IN(7,123,127, 216, 354, 1111, 1227, 1405, 1988)`
        );
    }

    /** `category` vem da URL: vai como bind (:category), nunca concatenado. */
    async getSubCostCenterCetegory(category) {
        const seq = Number(category);
        if (!Number.isInteger(seq) || seq <= 0) {
            throw new AppError('Categoria inválida.', 400, { code: 'MGPP_INVALID_CATEGORY' });
        }

        const param = seq === 1227 ? `OR SEQCATEGORIANIVEL1 = 1922` : ''
        
        return await oracleQuery(
            `SELECT DISTINCT SEQCATEGORIANIVEL2,
                CATEGORIANIVEL2
            FROM CONSINCODW.DWV_CATEGORIA
            WHERE 
                SEQCATEGORIANIVEL1 = :category ${param}
            ORDER BY CATEGORIANIVEL2`,
            { category: seq }
        );
    }

    async create(data) {
        let conn = await poolGlobal.getConnection();
        try {
            const [result] = await conn.execute(sqlInsertInventory(), buildInsertInventory(data))
            return { insertId: result.insertId }
        } catch (error) {
            if (error instanceof AppError) throw error;
            const status = error.sqlState === '45000' ? 400 : 500;
            throw new AppError(error.sqlMessage || error.message, status);
        } finally {
            if (conn) conn.release();
        }
    }

    async update(id, data) {
        let conn = await poolGlobal.getConnection();
        try {
            const [result] = await conn.execute(sqlUpdateInventory(), buildUpdateInventory(data, id))
            return { id_uptaded: id }
        } catch (error) {
            if (error instanceof AppError) throw error;
            const status = error.sqlState === '45000' ? 400 : 500;
            throw new AppError(error.sqlMessage || error.message, status);
        } finally {
            if (conn) conn.release();
        }
    }


}
module.exports = { MysqlInventoryRepository }