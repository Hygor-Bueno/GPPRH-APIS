/**
 * @fileoverview Acesso ao `poolGlobal` compartilhado pelos adapters do OCPP.
 *
 * Mesmo desenho do `cppp-mysql.helper`: concentra a tradução de erro para que
 * nenhuma mensagem crua do MySQL chegue ao cliente, e usa `pool.query()` (escape
 * do lado do cliente, continua parametrizado) para `LIMIT ?` e `IN (?)`.
 *
 * @module modules/global/infrastructure/ocpp/ocpp-mysql.helper
 */

const { poolGlobal } = require('../../../../config/mysql');
const { AppError } = require('../../../../errors/app.error');
const { OcppErrorCode } = require('../../domain/ocpp/ocpp.enums');

function wrap(error, message) {
    if (error instanceof AppError) return error;
    return new AppError(message, 500, { code: OcppErrorCode.MysqlError, details: error });
}

/** @returns {Promise<Array>} linhas. */
async function query(sql, params = [], conn = poolGlobal) {
    try {
        const [rows] = await conn.query(sql, params);
        return rows;
    } catch (error) {
        throw wrap(error, 'Erro ao acessar o banco de dados de ocorrências.');
    }
}

/** @returns {Promise<object>} `ResultSetHeader`. */
async function execute(sql, params = [], conn = poolGlobal) {
    try {
        const [result] = await conn.query(sql, params);
        return result;
    } catch (error) {
        throw wrap(error, 'Erro ao gravar no banco de dados de ocorrências.');
    }
}

/**
 * Bloco numa transação, com rollback e release garantidos.
 * @param {(conn: object) => Promise<*>} run
 */
async function transaction(run) {
    const conn = await poolGlobal.getConnection();
    try {
        await conn.beginTransaction();
        const result = await run(conn);
        await conn.commit();
        return result;
    } catch (error) {
        try { await conn.rollback(); } catch { /* conexão já pode ter caído */ }
        throw wrap(error, 'Erro ao gravar no banco de dados de ocorrências.');
    } finally {
        conn.release();
    }
}

async function count(sql, params = []) {
    const rows = await query(sql, params);
    return Number(rows[0]?.total ?? 0);
}

/** Violação de chave única (o erro original fica em `details` depois do `wrap`). */
function isDuplicate(error) {
    return (error?.details?.code ?? error?.code) === 'ER_DUP_ENTRY';
}

module.exports = { query, execute, transaction, count, isDuplicate };
