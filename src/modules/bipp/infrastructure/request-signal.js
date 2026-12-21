'use strict';

/**
 * @fileoverview Cancelamento das consultas que o navegador abandonou (decisão
 * H1, 2026-12-18, pendência 14 do ACPP).
 *
 * O front aborta o `fetch` quando a pessoa troca de filtro, de nível ou sai da
 * tela. Sem isto, a consulta abandonada continuava na fila (ou rodando) e
 * ocupava uma das vagas do DuckDB à toa.
 *
 * Como funciona:
 * - `bindRequestSignal` (middleware do roteador do BIPP) cria um
 *   `AbortController` por requisição e o aborta quando a conexão fecha ANTES da
 *   resposta terminar (`res` `close` sem `writableEnded`, o padrão do Express 5:
 *   o `close` do `req` não serve, ele dispara ao terminar de ler o corpo);
 * - o sinal fica num `AsyncLocalStorage`, então `query()` do
 *   `duckdb-mart.client.js` o encontra sem que cada caso de uso precise
 *   repassá-lo;
 * - a porta das consultas (`query-gate.js`) tira da fila quem foi cancelado e
 *   interrompe (`connection.interrupt()`) quem já estava rodando.
 *
 * Fora de uma requisição (testes, subida do serviço) não há sinal: nada muda.
 *
 * @module modules/bipp/infrastructure/request-signal
 */

const { AsyncLocalStorage } = require('node:async_hooks');

const storage = new AsyncLocalStorage();

/**
 * Middleware: liga o sinal de cancelamento à conexão desta requisição.
 *
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {Function} next
 */
function bindRequestSignal(req, res, next) {
    const controller = new AbortController();
    res.on('close', () => {
        if (!res.writableEnded) controller.abort();
    });
    storage.run({ signal: controller.signal }, next);
}

/**
 * Sinal da requisição em andamento, ou `null` fora de uma requisição.
 * @returns {AbortSignal|null}
 */
function currentSignal() {
    return storage.getStore()?.signal ?? null;
}

/** A requisição em andamento foi abandonada pelo cliente? */
function requestAborted() {
    return currentSignal()?.aborted === true;
}

/**
 * Executa `fn` com outro sinal no lugar do da requisição (o cache usa para a
 * consulta compartilhada, que só é cancelada quando TODOS os que esperam
 * desistem).
 *
 * @template T
 * @param {AbortSignal} signal
 * @param {() => T} fn
 * @returns {T}
 */
function runWithSignal(signal, fn) {
    return storage.run({ signal }, fn);
}

module.exports = { bindRequestSignal, currentSignal, requestAborted, runWithSignal };
