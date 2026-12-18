/**
 * @fileoverview Adapter MySQL do cadastro de colaboradores do GIPP ANTIGO
 * (`GIPP.rh_dados`), mesma conexão do `global` (como o `GIPP.gbo`). Só leitura,
 * só para a migração TEMPORÁRIA dos B.O.s.
 *
 * @module modules/global/infrastructure/ocpp/migration/mysql-legacy-employee.directory
 */

const { query, count } = require('../ocpp-mysql.helper');
const Q = require('../../../repositories/mysql/ocpp-migration/ocpp-legacy-employee.queries');

/** Matrícula do antigo é INT: vira texto (sem inventar zeros à esquerda). */
const shape = (row) => ({
    code: Number(row.code),
    registration: row.registration === null || row.registration === undefined ? null : String(row.registration),
    name: String(row.name ?? '').trim(),
    admitted: row.admitted || null,
    type: row.type || null,
    cpf: row.cpf || null,
});

class MysqlLegacyEmployeeDirectory {
    /** Todos, com CPF — para o índice da validação (uso interno). */
    async all() {
        return (await query(Q.SQL_LEGACY_ALL)).map(shape);
    }

    async findByCode(code) {
        const [row] = await query(Q.SQL_LEGACY_BY_CODE, [Number(code)]);
        return row ? shape(row) : null;
    }

    /** @param {{ search: ?string, page: number, limit: number }} filters */
    async search({ search, page, limit }) {
        const sql = Q.sqlLegacySearch(search, { limit, offset: (page - 1) * limit });
        const [rows, total] = await Promise.all([query(sql.list, sql.listParams), count(sql.count, sql.countParams)]);
        return { items: rows.map(shape), total };
    }
}

module.exports = { MysqlLegacyEmployeeDirectory };
