const { poolGlobal } = require('../../../../config/mysql');
const { AppError } = require('../../../../errors/app.error');
const { MgppPercentageRepositoryPort } = require("../../../global/application/mgpp/percentage/ports/mgpp-percentage-repositoy-port")
const { sqlListPercentage, sqlInsertPercentage, sqlUpdatePercentage, buildUpdatePercentage, buildInsertPercentage, sqlGetTotalPercentageSector, sqlGetPercentagesByBranchCode } = require('../../repositories/mysql/mgpp-percentages.queries')
const { sqlCurrentEmployees, sqlFindAssignments } = require('../../repositories/mysql/mgpp-sector-extras.queries')
const { syncSectorExtras } = require('./mysql-sector-extras.sync')

/**
 * Chave única violada → 409. `uq_mg_emp_current` é a trava do banco para a
 * mesma pessoa vigente em dois setores (corrida entre as 2 instâncias da API).
 */
function duplicateError(error) {
    if (error.code !== 'ER_DUP_ENTRY') return null;
    if (String(error.sqlMessage).includes('uq_mg_emp_current')) {
        return new AppError('Um dos encarregados já está vinculado a outro setor.', 409, { code: 'MGPP_EMPLOYEE_ALREADY_ASSIGNED' });
    }
    if (String(error.sqlMessage).includes('uq_mg_percentage_branch_cc')) {
        return new AppError('Este setor já está cadastrado nesta loja.', 409, { code: 'MGPP_SECTOR_DUPLICATE' });
    }
    return null;
}

class MysqlPercentegeRepository {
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

    async list() {
        const [rows] = await this._query(sqlListPercentage())
        return rows
    }
    async listByCode(code) {
        const [rows] = await this._query(sqlGetPercentagesByBranchCode(), code)
        return rows
    }

    async getTotalpercentageSector(branchCode, costcenterCode) {
        const [rows] = await this._query(sqlGetTotalPercentageSector(branchCode, costcenterCode))

        return rows[0].total
    }

    /** Vínculos vigentes do setor (para saber quem é novo antes de checar no Protheus). */
    async findCurrentEmployees(idPercentage) {
        const [rows] = await this._query(sqlCurrentEmployees(), [idPercentage])
        return rows
    }

    /** Vínculos vigentes dessas pessoas em outros setores (qualquer loja). */
    async findAssignments(employees, excludeId) {
        const pairs = employees.map(e => [e.employee_branch_code, e.employee_mat])
        const [rows] = await this._query(sqlFindAssignments(), [excludeId ?? 0, pairs])
        return rows
    }

    /**
     * Setor, subdivisões e encarregados na mesma transação: ou grava tudo,
     * ou nada. `extras` sem uma das listas = não mexe nela.
     * @private
     */
    async _write(work) {
        const conn = await poolGlobal.getConnection();
        try {
            await conn.beginTransaction();
            const result = await work(conn);
            await conn.commit();
            return result;
        } catch (error) {
            try { await conn.rollback(); } catch { }
            if (error instanceof AppError) throw error;
            const duplicate = duplicateError(error);
            if (duplicate) throw duplicate;
            const status = error.sqlState === '45000' ? 400 : 500;
            throw new AppError(error.sqlMessage || error.message, status);
        } finally {
            conn.release();
        }
    }

    async create(data, extras = {}) {
        return this._write(async conn => {
            const [result] = await conn.execute(sqlInsertPercentage(), buildInsertPercentage(data))
            await syncSectorExtras(conn, result.insertId, extras, data.id_user_fk)
            return { insertId: result.insertId }
        })
    }

    async update(id, data, extras = {}) {
        return this._write(async conn => {
            await conn.execute(sqlUpdatePercentage(), buildUpdatePercentage(data, id))
            await syncSectorExtras(conn, id, extras, data.id_user_fk)
            return { id_uptaded: id }
        })
    }
}

module.exports = { MysqlPercentegeRepository }