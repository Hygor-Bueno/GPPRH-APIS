'use strict';

/**
 * @fileoverview Conexão Oracle do ACPP (Análise Comercial Peg Pese).
 *
 * Duas diferenças, de propósito, em relação ao `oracleQuery()` compartilhado:
 *
 * 1. **Pool próprio e pequeno** (`createOraclePool`). As consultas do ACPP somam
 *    venda de um período inteiro no DW e podem levar dezenas de segundos; no
 *    pool compartilhado (poolMax 5) elas tirariam conexão da busca de preço do
 *    BPPP, que é tela de loja e precisa responder na hora.
 *
 * 2. **Trava de servidor.** O DSN de produção já caiu no `srvora02`, que tem
 *    dados antigos — a resposta sairia sem erro e errada. Antes de cada consulta
 *    a conexão confirma `SERVER_HOST`; se não for o esperado, ela é DESCARTADA
 *    do pool (`drop`) e outra é pedida, até 3 vezes. Mesma regra das
 *    ferramentas Python (Análise de Lucratividade, fase 1 do assistente).
 *
 * Variáveis de ambiente (todas opcionais):
 *   ACPP_ORACLE_EXPECTED_HOST   - servidor aceito. Padrão `srvora01`; `*` desliga a trava.
 *   ACPP_ORACLE_POOL_MAX        - conexões do pool do ACPP. Padrão 2.
 *   ACPP_ORACLE_CALL_TIMEOUT_MS - tempo máximo de uma consulta. Padrão 120000.
 *
 * @module modules/global/repositories/oracle/acpp.oracle.connection
 */

const { createOraclePool } = require('../../../../config/oracle');
const { AppError } = require('../../../../errors/app.error');

const HOST_SQL = `SELECT LOWER(SYS_CONTEXT('USERENV', 'SERVER_HOST')) AS HOST FROM DUAL`;
const HOST_ATTEMPTS = 3;

let _poolPromise = null;

function _expectedHost() {
    const v = (process.env.ACPP_ORACLE_EXPECTED_HOST ?? 'srvora01').trim().toLowerCase();
    return v === '*' ? null : v || 'srvora01';
}

function _positiveInt(value, fallback) {
    const n = parseInt(value, 10);
    return Number.isFinite(n) && n > 0 ? n : fallback;
}

function _getPool() {
    if (!_poolPromise) {
        _poolPromise = createOraclePool({
            poolMin: 0,
            poolMax: _positiveInt(process.env.ACPP_ORACLE_POOL_MAX, 2),
            queueTimeout: 60000,
        }).catch(err => {
            _poolPromise = null; // permite nova tentativa na próxima chamada
            throw err;
        });
    }
    return _poolPromise;
}

/**
 * `true` se o host do banco é o esperado. `srvora01` aceita também
 * `srvora01.dominio` (o SERVER_HOST pode vir qualificado).
 * @param {string|null} host
 * @param {string|null} expected
 */
function isExpectedHost(host, expected) {
    if (!expected) return true;
    const h = String(host || '').trim().toLowerCase();
    return h === expected || h.startsWith(`${expected}.`);
}

/**
 * Pega uma conexão do pool do ACPP já conferida contra o servidor esperado.
 * @returns {Promise<{conn: object, host: string}>}
 * @throws {AppError} 503 `ACPP_WRONG_DB_SERVER` se as 3 tentativas caírem em outro servidor
 */
async function _getCheckedConnection() {
    const pool = await _getPool();
    const expected = _expectedHost();
    let lastHost = null;

    for (let attempt = 1; attempt <= HOST_ATTEMPTS; attempt++) {
        const conn = await pool.getConnection();
        let host;
        try {
            const r = await conn.execute(HOST_SQL);
            host = r.rows?.[0]?.HOST ?? null;
        } catch (err) {
            await conn.close({ drop: true }).catch(() => {});
            throw err;
        }
        if (isExpectedHost(host, expected)) return { conn, host };

        lastHost = host;
        // Conexão no servidor errado não volta para o pool: a próxima chamada a reusaria.
        await conn.close({ drop: true }).catch(() => {});
    }

    throw new AppError(
        `Banco de dados indisponível no momento: a conexão caiu no servidor "${lastHost}" ` +
        `em vez de "${expected}". Tente novamente em alguns minutos.`,
        503,
        { code: 'ACPP_WRONG_DB_SERVER', details: { expected, received: lastHost } },
    );
}

/** Erro de consulta interrompida pelo `signal` (relatório cancelado). */
function cancelledError() {
    return new AppError('Consulta cancelada.', 499, { code: 'ACPP_QUERY_CANCELLED' });
}

/**
 * Executa uma consulta no pool do ACPP, com trava de servidor e tempo máximo.
 *
 * @param {string} sql   - SQL com bind variables nomeados (:name)
 * @param {object} binds - Valores dos bind variables
 * @param {{timeoutMs?: number, signal?: AbortSignal}} [options]
 *   - `timeoutMs`: tempo máximo desta consulta (padrão `ACPP_ORACLE_CALL_TIMEOUT_MS`).
 *     O worker de relatórios usa um valor maior que o das telas.
 *   - `signal`: ao abortar, a consulta em andamento é interrompida no banco (`conn.break()`).
 * @returns {Promise<object[]>} linhas como objetos (chaves em MAIÚSCULAS)
 */
async function acppQuery(sql, binds = {}, { timeoutMs, signal } = {}) {
    if (signal?.aborted) throw cancelledError();
    const { conn } = await _getCheckedConnection();
    const onAbort = () => { conn.break().catch(() => {}); };
    signal?.addEventListener('abort', onAbort, { once: true });
    let drop = false;
    try {
        conn.callTimeout = timeoutMs || _positiveInt(process.env.ACPP_ORACLE_CALL_TIMEOUT_MS, 120000);
        const result = await conn.execute(sql, binds, { fetchArraySize: 2000 });
        if (signal?.aborted) throw cancelledError();
        return result.rows || [];
    } catch (err) {
        if (signal?.aborted) throw cancelledError();
        if (isCallTimeout(err)) {
            drop = true;
            throw new AppError(
                'A consulta passou do tempo máximo. Restrinja o período, as lojas ou os filtros.',
                504,
                { code: 'ACPP_QUERY_TIMEOUT' },
            );
        }
        throw err;
    } finally {
        signal?.removeEventListener('abort', onAbort);
        // Conexão interrompida (break() ou tempo esgotado) não volta para o pool:
        // a sessão pode ter ficado num estado em que a próxima chamada falha.
        await (drop || signal?.aborted ? conn.close({ drop: true }) : conn.close()).catch(() => {});
    }
}

/**
 * Tempo máximo (`callTimeout`) estourado. O node-oracledb 6 embrulha o
 * DPI-1067/ORA-03156 em `NJS-123` com `errorNum` 0 — conferir só o código do
 * driver antigo deixava o erro sair como 500 genérico (visto em 08/12/2026).
 * @param {any} err
 */
function isCallTimeout(err) {
    if (!err) return false;
    if (err.code === 'NJS-123' || err.code === 'DPI-1067' || err.errorNum === 3156) return true;
    return /NJS-123|DPI-1067|ORA-03156/.test(String(err.message || ''));
}

/**
 * Servidor em que o pool do ACPP está conectado (diagnóstico / smoke test).
 * @returns {Promise<{host: string, expected: string|null}>}
 */
async function currentHost() {
    const { conn, host } = await _getCheckedConnection();
    await conn.close().catch(() => {});
    return { host, expected: _expectedHost() };
}

/** Fecha o pool do ACPP (scripts que precisam encerrar o processo). */
async function closeAcppPool() {
    if (!_poolPromise) return;
    const pool = await _poolPromise.catch(() => null);
    _poolPromise = null;
    if (pool) await pool.close(10);
}

module.exports = { acppQuery, currentHost, closeAcppPool, isExpectedHost, isCallTimeout };
