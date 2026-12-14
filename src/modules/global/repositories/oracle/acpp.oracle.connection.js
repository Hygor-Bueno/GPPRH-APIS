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
 * 3. **Duas filas** (`lane`). As análises (lucratividade, estoque, relatórios)
 *    levam minutos; os cadastros (lojas, árvore de categorias, compradores,
 *    busca de produto) e o simulador levam segundos. No mesmo pool, duas
 *    análises ocupavam as 2 conexões e os cadastros esperavam na fila até o
 *    front desistir (30 s) e o pool estourar (NJS-040 → 500) — a tela abria
 *    sem lojas nem categorias (14/12/2026). Agora:
 *      - `slow` (padrão): análises, pool `ACPP_ORACLE_POOL_MAX`;
 *      - `fast`: cadastros e simulador, pool próprio e menor tempo máximo.
 *
 * Variáveis de ambiente (todas opcionais):
 *   ACPP_ORACLE_EXPECTED_HOST        - servidor aceito. Padrão `srvora01`; `*` desliga a trava.
 *   ACPP_ORACLE_POOL_MAX             - conexões da fila das análises. Padrão 2.
 *   ACPP_ORACLE_CALL_TIMEOUT_MS      - tempo máximo de uma análise. Padrão 120000.
 *   ACPP_ORACLE_FAST_POOL_MAX        - conexões da fila rápida. Padrão 2.
 *   ACPP_ORACLE_FAST_CALL_TIMEOUT_MS - tempo máximo na fila rápida. Padrão 60000.
 *
 * @module modules/global/repositories/oracle/acpp.oracle.connection
 */

const { createOraclePool, isOracleCallTimeout, isOraclePoolBusy } = require('../../../../config/oracle');
const { AppError } = require('../../../../errors/app.error');

const HOST_SQL = `SELECT LOWER(SYS_CONTEXT('USERENV', 'SERVER_HOST')) AS HOST FROM DUAL`;
const HOST_ATTEMPTS = 3;

/**
 * Configuração de cada fila. `queueTimeout` da rápida é curto: se ela está
 * cheia, melhor um 503 claro em segundos do que a tela esperando um minuto.
 */
const LANES = {
    slow: () => ({
        poolMax: _positiveInt(process.env.ACPP_ORACLE_POOL_MAX, 2),
        queueTimeout: 60000,
        callTimeout: _positiveInt(process.env.ACPP_ORACLE_CALL_TIMEOUT_MS, 120000),
    }),
    fast: () => ({
        poolMax: _positiveInt(process.env.ACPP_ORACLE_FAST_POOL_MAX, 2),
        queueTimeout: 20000,
        callTimeout: _positiveInt(process.env.ACPP_ORACLE_FAST_CALL_TIMEOUT_MS, 60000),
    }),
};

/** @type {Map<string, Promise<object>>} */
const _pools = new Map();

function _expectedHost() {
    const v = (process.env.ACPP_ORACLE_EXPECTED_HOST ?? 'srvora01').trim().toLowerCase();
    return v === '*' ? null : v || 'srvora01';
}

function _positiveInt(value, fallback) {
    const n = parseInt(value, 10);
    return Number.isFinite(n) && n > 0 ? n : fallback;
}

function _laneOf(lane) {
    return lane === 'fast' ? 'fast' : 'slow';
}

function _getPool(lane) {
    if (!_pools.has(lane)) {
        const { poolMax, queueTimeout } = LANES[lane]();
        const promise = createOraclePool({ poolMin: 0, poolMax, queueTimeout }).catch(err => {
            _pools.delete(lane); // permite nova tentativa na próxima chamada
            throw err;
        });
        _pools.set(lane, promise);
    }
    return _pools.get(lane);
}

/** Pool sem conexão livre: 503 que diz o que fazer, em vez de 500 genérico. */
function busyError(lane, err) {
    return new AppError(
        lane === 'fast'
            ? 'O Consinco está ocupado no momento. Tente de novo em alguns segundos.'
            : 'Outras análises estão rodando agora. Aguarde um pouco e tente de novo, ou restrinja o período.',
        503,
        { code: 'ACPP_BUSY', details: { lane, message: err?.message } },
    );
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
async function _getCheckedConnection(lane = 'slow') {
    const pool = await _getPool(lane);
    const expected = _expectedHost();
    let lastHost = null;

    for (let attempt = 1; attempt <= HOST_ATTEMPTS; attempt++) {
        let conn;
        try {
            conn = await pool.getConnection();
        } catch (err) {
            if (isOraclePoolBusy(err)) throw busyError(lane, err);
            throw err;
        }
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
 * @param {{timeoutMs?: number, signal?: AbortSignal, lane?: 'slow'|'fast'}} [options]
 *   - `timeoutMs`: tempo máximo desta consulta (padrão: o da fila).
 *     O worker de relatórios usa um valor maior que o das telas.
 *   - `signal`: ao abortar, a consulta em andamento é interrompida no banco (`conn.break()`).
 *   - `lane`: `fast` para cadastros e simulador (segundos); padrão `slow` (análises).
 * @returns {Promise<object[]>} linhas como objetos (chaves em MAIÚSCULAS)
 * @throws {AppError} 503 `ACPP_BUSY` (fila cheia), 504 `ACPP_QUERY_TIMEOUT`, 499 `ACPP_QUERY_CANCELLED`
 */
async function acppQuery(sql, binds = {}, { timeoutMs, signal, lane } = {}) {
    if (signal?.aborted) throw cancelledError();
    const which = _laneOf(lane);
    const { conn } = await _getCheckedConnection(which);
    const onAbort = () => { conn.break().catch(() => {}); };
    signal?.addEventListener('abort', onAbort, { once: true });
    let drop = false;
    try {
        conn.callTimeout = timeoutMs || LANES[which]().callTimeout;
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

/** Tempo máximo estourado — a mesma regra do pool compartilhado (`config/oracle`). */
const isCallTimeout = isOracleCallTimeout;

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
    const pending = [..._pools.values()];
    _pools.clear();
    await Promise.all(pending.map(async (p) => {
        const pool = await p.catch(() => null);
        if (pool) await pool.close(10);
    }));
}

module.exports = { acppQuery, currentHost, closeAcppPool, isExpectedHost, isCallTimeout };
