/**
 * @fileoverview Oracle database connection pool.
 *
 * Pool lazy-inicializado — criado na primeira chamada de `oracleQuery()`.
 * Requer: npm install oracledb + Oracle Instant Client instalado no servidor.
 *
 * Variáveis de ambiente:
 *   ORACLE_USER           - Usuário Oracle
 *   ORACLE_PASSWORD       - Senha Oracle
 *   ORACLE_CONNECT_STRING - Ex: "192.168.0.10:1521/ORCL" ou "(DESCRIPTION=...)"
 *   ORACLE_CLIENT_PATH    - (opcional) caminho para o Oracle Instant Client
 *                           Ex: "C:\\oracle\\instantclient_21_3"
 *                           Se omitido, assume que o client está no PATH.
 *   ORACLE_CALL_TIMEOUT_MS - (opcional) tempo máximo de uma consulta do pool
 *                           compartilhado. Padrão 45000.
 *
 * Por que existe o tempo máximo: o pool compartilhado tem só 5 conexões e
 * atende BPPP, EPP, refeitório, MGPP e MIEPP. Sem limite, uma consulta presa no
 * Consinco segura a conexão indefinidamente; com 5 presas, toda tela que lê o
 * Oracle espera os 60s do `queueTimeout` e cai com NJS-040 (11/12/2026,
 * 09:06–09:13). Com o limite, a consulta lenta é interrompida, a conexão é
 * descartada e o pool volta a atender.
 *
 * @module config/oracle
 */

let oracledb;
try {
    oracledb = require('oracledb');
} catch {
    // oracledb não está instalado — as rotas Oracle retornarão erro descritivo
    oracledb = null;
}
require('dotenv').config();
const { AppError } = require('../errors/app.error');

/** Tempo máximo padrão de uma consulta do pool compartilhado (ms). */
const DEFAULT_CALL_TIMEOUT_MS = 45000;

// Retornar linhas como objetos ({ col: val }) em vez de arrays
if (oracledb) oracledb.outFormat = oracledb.OUT_FORMAT_OBJECT;

let _poolPromise = null;
let _clientInit  = false;

/**
 * Inicializa o Oracle Instant Client uma única vez por processo.
 * Apenas necessário se ORACLE_CLIENT_PATH estiver definido no .env.
 * @private
 */
function _initClient() {
    if (_clientInit) return;
    _clientInit = true;
    if (process.env.ORACLE_CLIENT_PATH) {
        oracledb.initOracleClient({ libDir: process.env.ORACLE_CLIENT_PATH });
    }
}

/**
 * Retorna o pool Oracle compartilhado (cria-o na primeira chamada).
 * @returns {Promise<oracledb.Pool>}
 * @throws {Error} Se oracledb não estiver instalado ou variáveis de ambiente ausentes.
 */
function getOraclePool() {
    if (!oracledb) {
        throw new Error(
            'oracledb não está instalado. Execute: npm install oracledb ' +
            'e instale o Oracle Instant Client no servidor.'
        );
    }
    if (!process.env.ORACLE_USER || !process.env.ORACLE_CONNECT_STRING) {
        throw new Error(
            'Variáveis de ambiente Oracle não configuradas: ORACLE_USER, ORACLE_PASSWORD, ORACLE_CONNECT_STRING'
        );
    }
    if (!_poolPromise) {
        _initClient();
        _poolPromise = oracledb.createPool({
            user:                    process.env.ORACLE_USER,
            password:                process.env.ORACLE_PASSWORD,
            connectString:           process.env.ORACLE_CONNECT_STRING,
            poolMin:                 1,
            poolMax:                 5,
            poolIncrement:           1,
            queueTimeout:            60000,
            useNewPasswordVerifiers: true   // suporte a hash moderno sem Thick mode
        });
    }
    return _poolPromise;
}

/** @private */
function _positiveInt(value, fallback) {
    const n = parseInt(value, 10);
    return Number.isFinite(n) && n > 0 ? n : fallback;
}

/**
 * Tempo máximo (`callTimeout`) estourado. O node-oracledb 6 embrulha o
 * DPI-1067/ORA-03156 em `NJS-123` com `errorNum` 0 — conferir só o código do
 * driver antigo deixava o erro sair como 500 genérico (visto em 08/12/2026).
 * @param {any} err
 * @returns {boolean}
 */
function isOracleCallTimeout(err) {
    if (!err) return false;
    if (err.code === 'NJS-123' || err.code === 'DPI-1067' || err.errorNum === 3156) return true;
    return /NJS-123|DPI-1067|ORA-03156/.test(String(err.message || ''));
}

/**
 * Pool sem conexão livre dentro do `queueTimeout` (NJS-040).
 * @param {any} err
 * @returns {boolean}
 */
function isOraclePoolBusy(err) {
    if (!err) return false;
    return err.code === 'NJS-040' || /NJS-040/.test(String(err.message || ''));
}

/**
 * Executa uma query Oracle e retorna todas as linhas como objetos.
 *
 * Toda consulta tem tempo máximo (`ORACLE_CALL_TIMEOUT_MS`, padrão 45s). Ao
 * estourar, a conexão é DESCARTADA do pool (a sessão pode ter ficado num
 * estado em que a próxima chamada falha) e sai 504 `ORACLE_QUERY_TIMEOUT`.
 * Pool sem conexão livre sai 503 `ORACLE_BUSY` em vez de 500 genérico.
 *
 * @param {string} sql   - SQL com bind variables nomeados (:name)
 * @param {object} binds - Valores dos bind variables
 * @param {{timeoutMs?: number}} [options] - `timeoutMs` troca o tempo máximo só desta consulta
 * @returns {Promise<object[]>}
 * @throws {AppError} 503 `ORACLE_BUSY` ou 504 `ORACLE_QUERY_TIMEOUT`
 */
async function oracleQuery(sql, binds = {}, { timeoutMs } = {}) {
    const pool = await getOraclePool();
    let conn;
    try {
        conn = await pool.getConnection();
    } catch (err) {
        if (isOraclePoolBusy(err)) {
            throw new AppError(
                'O Consinco está ocupado no momento. Tente novamente em alguns instantes.',
                503,
                { code: 'ORACLE_BUSY', details: { message: err.message } },
            );
        }
        throw err;
    }

    let drop = false;
    try {
        conn.callTimeout = _positiveInt(timeoutMs, 0)
            || _positiveInt(process.env.ORACLE_CALL_TIMEOUT_MS, DEFAULT_CALL_TIMEOUT_MS);
        const result = await conn.execute(sql, binds, {
            outFormat:      oracledb.OUT_FORMAT_OBJECT,
            fetchArraySize: 200
        });
        return result.rows || [];
    } catch (err) {
        if (isOracleCallTimeout(err)) {
            drop = true;
            throw new AppError(
                'A consulta ao Consinco passou do tempo máximo. Tente novamente ou restrinja os filtros.',
                504,
                { code: 'ORACLE_QUERY_TIMEOUT', details: { message: err.message } },
            );
        }
        throw err;
    } finally {
        // Falha ao devolver a conexão não pode esconder o resultado nem o erro
        // da consulta; fica só no log.
        await (drop ? conn.close({ drop: true }) : conn.close())
            .catch(err => console.error('[oracle] falha ao devolver a conexão ao pool:', err.message));
    }
}

/**
 * Valida e constrói uma lista segura de inteiros para cláusula IN.
 * Usado nas queries Oracle onde IN com bind array não é suportado nativamente.
 * Os valores DEVEM vir do banco de dados próprio (não de input do usuário).
 *
 * @param {(number|string)[]} ids - Array de IDs inteiros
 * @returns {string} Ex: "1234,5678,9012"
 * @throws {Error} Se algum valor não for inteiro válido
 */
function buildIntList(ids) {
    if (!Array.isArray(ids) || ids.length === 0) {
        throw new Error('buildIntList: lista vazia ou inválida');
    }
    return ids.map(id => {
        const n = parseInt(id, 10);
        if (isNaN(n) || !Number.isFinite(n)) {
            throw new Error(`buildIntList: valor inválido "${id}" — apenas inteiros são permitidos`);
        }
        return n;
    }).join(',');
}

/**
 * Cria um pool Oracle PRÓPRIO, separado do compartilhado de `getOraclePool()`.
 *
 * Mesmas credenciais e mesma inicialização do Instant Client (Thick mode) do
 * pool compartilhado — só o tamanho muda. Existe para que um módulo de
 * consultas pesadas (ex.: ACPP, análise comercial) não ocupe as conexões que
 * as telas rápidas (BPPP) usam. Quem chama guarda a promise e a reaproveita.
 *
 * @param {{poolMin?:number, poolMax?:number, queueTimeout?:number}} [options]
 * @returns {Promise<oracledb.Pool>}
 * @throws {Error} Se oracledb não estiver instalado ou variáveis de ambiente ausentes.
 */
function createOraclePool({ poolMin = 0, poolMax = 2, queueTimeout = 60000 } = {}) {
    if (!oracledb) {
        throw new Error(
            'oracledb não está instalado. Execute: npm install oracledb ' +
            'e instale o Oracle Instant Client no servidor.'
        );
    }
    if (!process.env.ORACLE_USER || !process.env.ORACLE_CONNECT_STRING) {
        throw new Error(
            'Variáveis de ambiente Oracle não configuradas: ORACLE_USER, ORACLE_PASSWORD, ORACLE_CONNECT_STRING'
        );
    }
    _initClient();
    return oracledb.createPool({
        user:          process.env.ORACLE_USER,
        password:      process.env.ORACLE_PASSWORD,
        connectString: process.env.ORACLE_CONNECT_STRING,
        poolMin,
        poolMax,
        poolIncrement: 1,
        queueTimeout,
    });
}

module.exports = {
    getOraclePool, oracleQuery, buildIntList, createOraclePool,
    isOracleCallTimeout, isOraclePoolBusy, DEFAULT_CALL_TIMEOUT_MS,
};
