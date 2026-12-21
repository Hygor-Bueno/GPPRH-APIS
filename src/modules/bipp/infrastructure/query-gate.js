'use strict';

/**
 * @fileoverview Porta de entrada das consultas ao DuckDB do BIPP (decisão D6,
 * 2026-12-17): limite de consultas simultâneas, fila curta e tempo máximo por
 * consulta. Mesmo espírito do `oracleQuery` da API (`config/oracle.js`).
 *
 * - No máximo `maxConcurrent` consultas rodando ao mesmo tempo (padrão 2, o
 *   mesmo número de threads do DuckDB). As demais esperam numa fila.
 * - Fila com no máximo `queueMax` consultas. Cheia → 503 `BIPP_BUSY`, na hora,
 *   sem esperar.
 * - Tempo máximo por consulta (`timeoutMs`), contado do INÍCIO DA EXECUÇÃO,
 *   não da espera na fila. Estourou → a consulta é interrompida de fato no
 *   DuckDB (o `signal` é abortado e quem executa chama `connection.interrupt()`)
 *   e sai 504 `BIPP_QUERY_TIMEOUT`.
 * - A vaga volta em qualquer caminho: sucesso, erro ou tempo esgotado. No tempo
 *   esgotado ela volta quando a consulta interrompida termina; se o DuckDB não
 *   parar em `graceMs`, a vaga é liberada assim mesmo e fica registrado no log
 *   (senão uma consulta presa travaria o serviço inteiro em 503).
 * - Cancelamento (decisão H1, 2026-12-18): `run(task, { signal })` recebe o
 *   sinal da requisição HTTP (`request-signal.js`). Cliente desistiu → quem
 *   está na FILA sai sem executar; quem está RODANDO é interrompido como no
 *   tempo esgotado. Os dois saem com 499 `BIPP_CANCELLED`, que não é 5xx e
 *   não vai para o log de erro: é o uso normal da tela (troca de filtro).
 *
 * Atenção ao contar: cada pasta dispara VÁRIAS consultas em paralelo (a de
 * Ativo Fixo, 11). A fila conta consultas, não requisições — por isso o padrão
 * dela não é pequeno demais (ver `DEFAULTS`).
 *
 * @module modules/bipp/infrastructure/query-gate
 */

const { AppError } = require('../../../errors/app.error');

/**
 * Padrões das variáveis de ambiente.
 * `queueMax` 50: abrir o GAPP dispara filtros (8 consultas) + uma pasta (até
 * 11) ao mesmo tempo; com 10 na fila, uma pessoa sozinha já tomaria 503.
 * 50 cabe ~3 aberturas simultâneas e continua limitando o pior caso
 * (50 × 15 s ÷ 2 ≈ 6 min de fila, antes disso o proxy desiste).
 */
const DEFAULTS = Object.freeze({ maxConcurrent: 2, queueMax: 50, timeoutMs: 15000 });

/** Depois do interrupt, quanto esperar a consulta parar antes de liberar a vaga mesmo assim. */
const INTERRUPT_GRACE_MS = 5000;

/** Inteiro >= `min`, ou o padrão se a variável não foi definida (também usado por `pivot-config.js`). */
function intVar(env, name, fallback, min) {
    const raw = env[name];
    if (raw === undefined || String(raw).trim() === '') return fallback;
    const text = String(raw).trim();
    if (!/^\d+$/.test(text) || Number(text) < min) {
        throw new Error(`${name} inválido: "${raw}" (inteiro, mínimo ${min})`);
    }
    return Number(text);
}

/**
 * Lê e valida `BIPP_MAX_CONCURRENT`, `BIPP_QUEUE_MAX` e `BIPP_QUERY_TIMEOUT_MS`.
 * Chamado na subida do serviço: valor inválido impede o `api-bipp` de subir.
 *
 * @param {Object} [env=process.env]
 * @returns {{ maxConcurrent: number, queueMax: number, timeoutMs: number }}
 * @throws {Error} variável com valor inválido
 */
function parseGateConfig(env = process.env) {
    return {
        maxConcurrent: intVar(env, 'BIPP_MAX_CONCURRENT', DEFAULTS.maxConcurrent, 1),
        queueMax: intVar(env, 'BIPP_QUEUE_MAX', DEFAULTS.queueMax, 0),
        timeoutMs: intVar(env, 'BIPP_QUERY_TIMEOUT_MS', DEFAULTS.timeoutMs, 1000),
    };
}

/** Fila cheia: 503 que diz o que fazer, em vez de 500 genérico. */
function busyError(queued) {
    return new AppError(
        'O BI está com muitas consultas neste momento. Tente de novo em alguns segundos.',
        503,
        { code: 'BIPP_BUSY', details: { message: `fila de consultas cheia (${queued} esperando)` } },
    );
}

/** Tempo máximo estourado: a consulta já foi interrompida no DuckDB. */
function timeoutError(timeoutMs) {
    return new AppError(
        'A consulta passou do tempo máximo. Restrinja o período ou os filtros e tente de novo.',
        504,
        { code: 'BIPP_QUERY_TIMEOUT', details: { message: `consulta interrompida após ${timeoutMs} ms` } },
    );
}

/**
 * Cliente desistiu (fechou a conexão antes da resposta). 499 é o "client closed
 * request" dos proxies: fica fora do log de 5xx do `errorHandler`, e a
 * resposta não chega a ninguém.
 */
function cancelledError() {
    return new AppError('A consulta foi cancelada porque a tela não espera mais por ela.', 499, { code: 'BIPP_CANCELLED' });
}

/** @param {unknown} error */
const isCancelled = error => error?.code === 'BIPP_CANCELLED';

/**
 * @param {Object} options
 * @param {number} options.maxConcurrent - consultas rodando ao mesmo tempo (>= 1)
 * @param {number} options.queueMax      - consultas esperando (>= 0)
 * @param {number} options.timeoutMs     - tempo máximo de cada consulta, desde o início da execução
 * @param {number} [options.graceMs]     - espera depois do interrupt antes de liberar a vaga à força
 * @param {{ error: Function }} [options.logger]
 */
function createQueryGate({ maxConcurrent, queueMax, timeoutMs, graceMs = INTERRUPT_GRACE_MS, logger = console }) {
    let active = 0;
    /** @type {Array<{ resolve: () => void }>} */
    const waiting = [];

    /**
     * Pega uma vaga ou entra na fila. Com `signal`, quem desiste na fila sai
     * dela sem executar (499 `BIPP_CANCELLED`) e não ocupa lugar de ninguém.
     */
    function acquire(signal) {
        if (signal?.aborted) return Promise.reject(cancelledError());
        if (active < maxConcurrent) {
            active += 1;
            return Promise.resolve();
        }
        if (waiting.length >= queueMax) return Promise.reject(busyError(waiting.length));
        return new Promise((resolve, reject) => {
            const entry = {
                resolve: () => {
                    signal?.removeEventListener('abort', onAbort);
                    resolve();
                },
            };
            function onAbort() {
                const index = waiting.indexOf(entry);
                if (index === -1) return; // já recebeu a vaga
                waiting.splice(index, 1);
                reject(cancelledError());
            }
            signal?.addEventListener('abort', onAbort, { once: true });
            waiting.push(entry);
        });
    }

    /** Passa a vaga direto ao primeiro da fila (ninguém fura a fila); sem fila, devolve. */
    function release() {
        const next = waiting.shift();
        if (next) next.resolve();
        else active -= 1;
    }

    /**
     * Executa `task` dentro do limite. `task` recebe um `AbortSignal` que é
     * abortado quando o tempo estoura: quem executa deve interromper a consulta.
     *
     * @template T
     * @param {(signal: AbortSignal) => Promise<T>} task
     * @param {Object} [options]
     * @param {AbortSignal|null} [options.signal] - sinal da requisição: abortado = cliente desistiu
     * @returns {Promise<T>}
     * @throws {AppError} 503 `BIPP_BUSY` (fila cheia), 504 `BIPP_QUERY_TIMEOUT` ou 499 `BIPP_CANCELLED`
     */
    async function run(task, { signal = null } = {}) {
        await acquire(signal);

        let released = false;
        const releaseOnce = () => {
            if (released) return;
            released = true;
            release();
        };

        const controller = new AbortController();
        const execution = Promise.resolve().then(() => task(controller.signal));
        // A vaga volta quando a consulta termina de verdade, com sucesso ou erro.
        execution.then(releaseOnce, releaseOnce);

        /** Interrompe a consulta; se ela não parar na carência, libera a vaga assim mesmo. */
        const interrupt = (report) => {
            controller.abort();
            const grace = setTimeout(() => {
                if (released) return;
                report(`[bipp] consulta não parou ${graceMs} ms depois do interrupt; vaga liberada assim mesmo`);
                releaseOnce();
            }, graceMs);
            if (typeof grace.unref === 'function') grace.unref();
        };

        let timer;
        const deadline = new Promise((resolve, reject) => {
            timer = setTimeout(() => {
                // Rejeita ANTES de abortar: o erro do interrupt não pode chegar primeiro.
                reject(timeoutError(timeoutMs));
                interrupt(message => logger.error(message));
            }, timeoutMs);
        });

        // Cliente desistiu no meio da execução: mesmo caminho do tempo esgotado,
        // sem log de erro (cancelar é normal). Só a consulta presa vira aviso.
        let onCancel = null;
        const cancelled = new Promise((resolve, reject) => {
            if (!signal) return;
            onCancel = () => {
                reject(cancelledError());
                interrupt(message => (logger.warn || logger.error)(message));
            };
            if (signal.aborted) onCancel(); // desistiu enquanto recebia a vaga
            else signal.addEventListener('abort', onCancel, { once: true });
        });

        try {
            return await Promise.race([execution, deadline, cancelled]);
        } finally {
            clearTimeout(timer);
            if (onCancel) signal.removeEventListener('abort', onCancel);
        }
    }

    /** Situação agora (para o `/bipp/health`). */
    function stats() {
        return {
            active,
            queued: waiting.length,
            max_concurrent: maxConcurrent,
            queue_max: queueMax,
            timeout_ms: timeoutMs,
        };
    }

    return { run, stats };
}

module.exports = {
    createQueryGate, parseGateConfig, intVar, busyError, cancelledError, isCancelled, DEFAULTS, INTERRUPT_GRACE_MS,
};
