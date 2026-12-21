'use strict';

/**
 * Cancelamento da consulta que o navegador abandonou (decisão H1, pendência 14
 * do ACPP): conexão fechada antes da resposta → a consulta sai da fila sem
 * executar, ou é interrompida se já rodava; a vaga volta; nenhum 5xx nem log
 * de erro. Inclui um servidor HTTP de verdade com o cliente desistindo.
 */

const http = require('node:http');
const { EventEmitter } = require('node:events');
const express = require('express');

const { createQueryGate } = require('../infrastructure/query-gate');
const { createSheetCache } = require('../infrastructure/sheet-cache');
const { bindRequestSignal, currentSignal } = require('../infrastructure/request-signal');
const { asyncHandler } = require('../../../middlewares/async-handler.middleware');
const { errorHandler } = require('../../../middlewares/error.middleware');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const quietLogger = () => ({ error: jest.fn(), warn: jest.fn() });

function deferred() {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
}

/** "Consulta" que só termina quando é interrompida, como o DuckDB depois do interrupt(). */
const untilInterrupted = (onStart = () => {}) => signal => new Promise((resolve, reject) => {
    onStart(signal);
    signal.addEventListener('abort', () => reject(new Error('INTERRUPT Error: Interrupted!')));
});

describe('query-gate — cancelamento pelo cliente', () => {
    test('na fila: sai sem executar, 499 BIPP_CANCELLED, e não ocupa lugar', async () => {
        const logger = quietLogger();
        const gate = createQueryGate({ maxConcurrent: 1, queueMax: 5, timeoutMs: 5000, logger });
        const hold = deferred();
        const first = gate.run(() => hold.promise);
        const controller = new AbortController();
        const task = jest.fn(async () => 'não devia rodar');
        const cancelled = gate.run(task, { signal: controller.signal });
        const third = gate.run(async () => 'terceira');
        await sleep(0);
        expect(gate.stats()).toMatchObject({ active: 1, queued: 2 });

        controller.abort();
        await expect(cancelled).rejects.toMatchObject({ statusCode: 499, code: 'BIPP_CANCELLED' });
        expect(gate.stats()).toMatchObject({ active: 1, queued: 1 });

        hold.resolve('primeira');
        await expect(first).resolves.toBe('primeira');
        await expect(third).resolves.toBe('terceira');
        expect(task).not.toHaveBeenCalled();
        expect(gate.stats()).toMatchObject({ active: 0, queued: 0 });
        expect(logger.error).not.toHaveBeenCalled();
        expect(logger.warn).not.toHaveBeenCalled();
    });

    test('já cancelado antes de pedir a vaga: nem entra', async () => {
        const gate = createQueryGate({ maxConcurrent: 1, queueMax: 5, timeoutMs: 5000, logger: quietLogger() });
        const controller = new AbortController();
        controller.abort();
        const task = jest.fn();
        await expect(gate.run(task, { signal: controller.signal })).rejects.toMatchObject({ code: 'BIPP_CANCELLED' });
        expect(task).not.toHaveBeenCalled();
        expect(gate.stats()).toMatchObject({ active: 0, queued: 0 });
    });

    test('em execução: interrupt (signal da consulta abortado), 499, vaga liberada para a fila, sem log', async () => {
        const logger = quietLogger();
        const gate = createQueryGate({ maxConcurrent: 1, queueMax: 5, timeoutMs: 5000, logger });
        const controller = new AbortController();
        let querySignal;
        const running = gate.run(untilInterrupted((s) => { querySignal = s; }), { signal: controller.signal });
        const next = gate.run(async () => 'próxima');
        await sleep(0);
        expect(gate.stats()).toMatchObject({ active: 1, queued: 1 });

        controller.abort();
        await expect(running).rejects.toMatchObject({ statusCode: 499, code: 'BIPP_CANCELLED' });
        expect(querySignal.aborted).toBe(true);
        await expect(next).resolves.toBe('próxima');
        expect(gate.stats()).toMatchObject({ active: 0, queued: 0 });
        expect(logger.error).not.toHaveBeenCalled();
        expect(logger.warn).not.toHaveBeenCalled();
    });

    test('consulta que ignora o interrupt depois do cancelamento: vaga liberada na carência, com aviso (não erro)', async () => {
        const logger = quietLogger();
        const gate = createQueryGate({ maxConcurrent: 1, queueMax: 5, timeoutMs: 5000, graceMs: 30, logger });
        const controller = new AbortController();
        const stuck = deferred();
        const running = gate.run(() => stuck.promise, { signal: controller.signal });
        const next = gate.run(async () => 'liberou');
        await sleep(0);
        controller.abort();
        await expect(running).rejects.toMatchObject({ code: 'BIPP_CANCELLED' });
        await expect(next).resolves.toBe('liberou');
        expect(logger.warn).toHaveBeenCalledTimes(1);
        expect(logger.error).not.toHaveBeenCalled();
        stuck.resolve('tarde');
        await sleep(0);
        expect(gate.stats()).toMatchObject({ active: 0, queued: 0 });
    });

    test('consulta que termina normal não deixa listener nem aborta nada depois', async () => {
        const gate = createQueryGate({ maxConcurrent: 1, queueMax: 5, timeoutMs: 5000, logger: quietLogger() });
        const controller = new AbortController();
        let querySignal;
        await expect(gate.run(async (s) => { querySignal = s; return 1; }, { signal: controller.signal })).resolves.toBe(1);
        controller.abort(); // a conexão fecha depois da resposta: nada acontece
        expect(querySignal.aborted).toBe(false);
    });

    test('errorHandler: 499 BIPP_CANCELLED não é 5xx e não vai para o log', async () => {
        const gate = createQueryGate({ maxConcurrent: 1, queueMax: 0, timeoutMs: 5000, logger: quietLogger() });
        const controller = new AbortController();
        controller.abort();
        const err = await gate.run(async () => 1, { signal: controller.signal }).catch(e => e);
        const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
        const res = { status: jest.fn(() => res), json: jest.fn(() => res) };
        errorHandler(err, { method: 'GET', originalUrl: '/bipp/acpp/pivot' }, res, () => {});
        expect(res.status).toHaveBeenCalledWith(499);
        expect(spy).not.toHaveBeenCalled();
        spy.mockRestore();
    });
});

describe('request-signal', () => {
    test('fechou antes da resposta → aborta; fechou depois da resposta → não aborta', () => {
        const ended = new EventEmitter();
        ended.writableEnded = false;
        let signal;
        bindRequestSignal({}, ended, () => { signal = currentSignal(); });
        expect(signal.aborted).toBe(false);
        ended.emit('close');
        expect(signal.aborted).toBe(true);

        const finished = new EventEmitter();
        finished.writableEnded = false;
        let other;
        bindRequestSignal({}, finished, () => { other = currentSignal(); });
        finished.writableEnded = true;
        finished.emit('close');
        expect(other.aborted).toBe(false);
    });

    test('fora de uma requisição: sem sinal', () => {
        expect(currentSignal()).toBeNull();
    });

    test('o sinal acompanha o código assíncrono da requisição', async () => {
        const res = new EventEmitter();
        res.writableEnded = false;
        const seen = await new Promise((resolve) => {
            bindRequestSignal({}, res, async () => {
                await sleep(5);
                await Promise.resolve();
                resolve(currentSignal());
            });
        });
        expect(seen).not.toBeNull();
        res.emit('close');
        expect(seen.aborted).toBe(true);
    });
});

describe('sheet-cache — consulta compartilhada só cai quando TODOS desistem', () => {
    /** Uma "requisição" com o sinal do bindRequestSignal; `run` executa dentro dela. */
    function fakeRequest() {
        const res = new EventEmitter();
        res.writableEnded = false;
        return {
            run: (fn) => {
                let out;
                bindRequestSignal({}, res, () => { out = fn(); }); // chama o next na hora
                return out;
            },
            close: () => res.emit('close'),
        };
    }

    test('um desiste, o outro continua: a consulta NÃO é cancelada e os dois recebem o resultado', async () => {
        const cache = createSheetCache();
        const gate = createQueryGate({ maxConcurrent: 1, queueMax: 5, timeoutMs: 5000, logger: quietLogger() });
        const done = deferred();
        let querySignal;
        const fn = jest.fn(() => gate.run((s) => { querySignal = s; return done.promise; }, { signal: currentSignal() }));
        const a = fakeRequest();
        const b = fakeRequest();
        const first = a.run(() => cache.wrap('k', fn));
        const second = b.run(() => cache.wrap('k', fn));
        await sleep(0);

        a.close(); // A trocou de filtro; B (mesmo nível) continua esperando
        await sleep(0);
        expect(querySignal.aborted).toBe(false);

        done.resolve('nível');
        await expect(first).resolves.toBe('nível');
        await expect(second).resolves.toBe('nível');
        expect(fn).toHaveBeenCalledTimes(1);
    });

    test('todos desistem: a consulta é interrompida (499) e não fica no cache', async () => {
        const cache = createSheetCache();
        const gate = createQueryGate({ maxConcurrent: 1, queueMax: 5, timeoutMs: 5000, logger: quietLogger() });
        let querySignal;
        const fn = () => gate.run(untilInterrupted((s) => { querySignal = s; }), { signal: currentSignal() });
        const a = fakeRequest();
        const b = fakeRequest();
        const first = a.run(() => cache.wrap('k', fn));
        const second = b.run(() => cache.wrap('k', fn));
        await sleep(0);

        a.close();
        await sleep(0);
        expect(querySignal.aborted).toBe(false);
        b.close();
        await expect(first).rejects.toMatchObject({ code: 'BIPP_CANCELLED' });
        await expect(second).rejects.toMatchObject({ code: 'BIPP_CANCELLED' });
        expect(querySignal.aborted).toBe(true);
        expect(gate.stats()).toMatchObject({ active: 0, queued: 0 });
        expect(cache.size()).toBe(0);
    });

    test('na fila: todos desistem → sai da fila sem executar', async () => {
        const cache = createSheetCache();
        const gate = createQueryGate({ maxConcurrent: 1, queueMax: 5, timeoutMs: 5000, logger: quietLogger() });
        const hold = deferred();
        const busy = gate.run(() => hold.promise);
        const task = jest.fn(async () => 'x');
        const a = fakeRequest();
        const pending = a.run(() => cache.wrap('k', () => gate.run(task, { signal: currentSignal() })));
        await sleep(0);
        expect(gate.stats()).toMatchObject({ queued: 1 });
        a.close();
        await expect(pending).rejects.toMatchObject({ code: 'BIPP_CANCELLED' });
        expect(gate.stats()).toMatchObject({ queued: 0 });
        hold.resolve();
        await busy;
        expect(task).not.toHaveBeenCalled();
    });

    test('quem chega depois do cancelamento (e não desistiu) refaz a consulta uma vez', async () => {
        const cache = createSheetCache();
        const gate = createQueryGate({ maxConcurrent: 1, queueMax: 5, timeoutMs: 5000, logger: quietLogger() });
        const a = fakeRequest();
        const b = fakeRequest();
        const first = a.run(() => cache.wrap('k', () => gate.run(untilInterrupted(), { signal: currentSignal() })));
        await sleep(0);
        a.close(); // consulta cancelada; a rejeição ainda não saiu do cache
        const retry = jest.fn(async () => 'resultado de B');
        const second = b.run(() => cache.wrap('k', retry));
        await expect(first).rejects.toMatchObject({ code: 'BIPP_CANCELLED' });
        await expect(second).resolves.toBe('resultado de B');
        expect(retry).toHaveBeenCalledTimes(1);
        expect(await cache.wrap('k', async () => 'não')).toBe('resultado de B');
    });

    test('sem requisição (testes, subida): nunca cancela', async () => {
        const cache = createSheetCache();
        expect(await cache.wrap('k', async () => currentSignal().aborted)).toBe(false);
    });
});

describe('HTTP de verdade: o navegador desiste no meio', () => {
    test('consulta interrompida, vaga devolvida, nenhum 5xx no log; pedido concluído não cancela nada', async () => {
        const gate = createQueryGate({ maxConcurrent: 1, queueMax: 5, timeoutMs: 5000, logger: quietLogger() });
        const started = deferred();
        const stopped = deferred();
        const router = express.Router();
        router.use(bindRequestSignal);
        router.get('/lenta', asyncHandler(async (req, res) => {
            const out = await gate.run(untilInterrupted((s) => {
                started.resolve();
                s.addEventListener('abort', () => stopped.resolve());
            }), { signal: currentSignal() });
            res.json(out);
        }));
        router.get('/rapida', asyncHandler(async (req, res) => {
            res.json(await gate.run(async () => 'ok', { signal: currentSignal() }));
        }));
        const app = express();
        app.use(router);
        app.use(errorHandler);

        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
        const server = http.createServer(app);
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        const { port } = server.address();
        try {
            const client = http.get({ host: '127.0.0.1', port, path: '/lenta' });
            client.on('error', () => {}); // o próprio cliente derrubou
            await started.promise;
            expect(gate.stats()).toMatchObject({ active: 1 });
            client.destroy();
            await stopped.promise; // o interrupt chegou à consulta
            await sleep(20);
            expect(gate.stats()).toMatchObject({ active: 0, queued: 0 });

            const body = await new Promise((resolve, reject) => {
                http.get({ host: '127.0.0.1', port, path: '/rapida' }, (res) => {
                    let data = '';
                    res.on('data', (c) => { data += c; });
                    res.on('end', () => resolve({ status: res.statusCode, data }));
                }).on('error', reject);
            });
            expect(body).toEqual({ status: 200, data: '"ok"' });
            expect(errorSpy).not.toHaveBeenCalled();
        } finally {
            errorSpy.mockRestore();
            await new Promise(resolve => server.close(resolve));
        }
    });
});
