'use strict';

/**
 * Porta das consultas do BIPP (D6): limite de simultâneas, fila (503
 * BIPP_BUSY), tempo máximo (504 BIPP_QUERY_TIMEOUT) e vaga liberada em
 * qualquer caminho. Sem DuckDB: as "consultas" são promessas controladas.
 */

const { createQueryGate, parseGateConfig, DEFAULTS } = require('../infrastructure/query-gate');
const { errorHandler } = require('../../../middlewares/error.middleware');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Promessa que o teste resolve/rejeita quando quiser. */
function deferred() {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
}

const silentLogger = () => ({ error: jest.fn(), warn: jest.fn() });

describe('parseGateConfig', () => {
    test('sem variáveis: padrões', () => {
        expect(parseGateConfig({})).toEqual({ maxConcurrent: 2, queueMax: 50, timeoutMs: 15000 });
        expect(DEFAULTS).toEqual({ maxConcurrent: 2, queueMax: 50, timeoutMs: 15000 });
    });

    test('valores válidos', () => {
        expect(parseGateConfig({ BIPP_MAX_CONCURRENT: '3', BIPP_QUEUE_MAX: '0', BIPP_QUERY_TIMEOUT_MS: ' 30000 ' }))
            .toEqual({ maxConcurrent: 3, queueMax: 0, timeoutMs: 30000 });
    });

    test.each([
        ['BIPP_MAX_CONCURRENT', '0'],
        ['BIPP_MAX_CONCURRENT', 'dois'],
        ['BIPP_QUEUE_MAX', '-1'],
        ['BIPP_QUEUE_MAX', '1.5'],
        ['BIPP_QUERY_TIMEOUT_MS', '500'],
        ['BIPP_QUERY_TIMEOUT_MS', '15s'],
    ])('%s=%s → não sobe', (name, value) => {
        expect(() => parseGateConfig({ [name]: value })).toThrow(name);
    });
});

describe('createQueryGate — limite e fila', () => {
    test('no máximo N rodando; o resto espera na ordem de chegada', async () => {
        const gate = createQueryGate({ maxConcurrent: 2, queueMax: 10, timeoutMs: 5000, logger: silentLogger() });
        const tasks = [deferred(), deferred(), deferred(), deferred()];
        const started = [];
        const results = tasks.map((d, i) => gate.run(async () => { started.push(i); return d.promise; }));

        await sleep(0);
        expect(started).toEqual([0, 1]);
        expect(gate.stats()).toMatchObject({ active: 2, queued: 2 });

        tasks[1].resolve('b');
        await expect(results[1]).resolves.toBe('b');
        await sleep(0);
        expect(started).toEqual([0, 1, 2]);
        expect(gate.stats()).toMatchObject({ active: 2, queued: 1 });

        tasks[0].resolve('a');
        tasks[2].resolve('c');
        tasks[3].resolve('d');
        await expect(Promise.all(results)).resolves.toEqual(['a', 'b', 'c', 'd']);
        expect(gate.stats()).toMatchObject({ active: 0, queued: 0 });
    });

    test('fila cheia → 503 BIPP_BUSY na hora, e a consulta nem começa', async () => {
        const gate = createQueryGate({ maxConcurrent: 1, queueMax: 1, timeoutMs: 5000, logger: silentLogger() });
        const hold = deferred();
        const first = gate.run(() => hold.promise);
        const second = gate.run(async () => 'segunda');
        const third = jest.fn(async () => 'terceira');

        await expect(gate.run(third)).rejects.toMatchObject({ statusCode: 503, code: 'BIPP_BUSY' });
        expect(third).not.toHaveBeenCalled();

        hold.resolve('primeira');
        await expect(first).resolves.toBe('primeira');
        await expect(second).resolves.toBe('segunda');
        expect(gate.stats()).toMatchObject({ active: 0, queued: 0 });
    });

    test('fila 0: além do limite de simultâneas, 503 direto', async () => {
        const gate = createQueryGate({ maxConcurrent: 1, queueMax: 0, timeoutMs: 5000, logger: silentLogger() });
        const hold = deferred();
        const first = gate.run(() => hold.promise);
        await expect(gate.run(async () => 1)).rejects.toMatchObject({ code: 'BIPP_BUSY' });
        hold.resolve(1);
        await first;
    });

    test('erro da consulta passa adiante e devolve a vaga', async () => {
        const gate = createQueryGate({ maxConcurrent: 1, queueMax: 5, timeoutMs: 5000, logger: silentLogger() });
        await expect(gate.run(async () => { throw new Error('Binder Error'); })).rejects.toThrow('Binder Error');
        expect(gate.stats()).toMatchObject({ active: 0, queued: 0 });
        await expect(gate.run(async () => 'ok')).resolves.toBe('ok');
    });
});

describe('createQueryGate — tempo máximo', () => {
    test('estourou → 504 BIPP_QUERY_TIMEOUT, signal abortado e vaga liberada para a fila', async () => {
        const gate = createQueryGate({ maxConcurrent: 1, queueMax: 5, timeoutMs: 40, logger: silentLogger() });
        let seenSignal;
        // "Consulta" que só termina quando é interrompida, como o DuckDB após interrupt().
        const slow = gate.run(signal => new Promise((resolve, reject) => {
            seenSignal = signal;
            signal.addEventListener('abort', () => reject(new Error('INTERRUPT Error: Interrupted!')));
        }));
        const next = gate.run(async () => 'próxima');

        await expect(slow).rejects.toMatchObject({ statusCode: 504, code: 'BIPP_QUERY_TIMEOUT' });
        expect(seenSignal.aborted).toBe(true);
        await expect(next).resolves.toBe('próxima');
        expect(gate.stats()).toMatchObject({ active: 0, queued: 0 });
    });

    test('o tempo conta do início da execução, não da espera na fila', async () => {
        const gate = createQueryGate({ maxConcurrent: 1, queueMax: 5, timeoutMs: 150, logger: silentLogger() });
        const first = gate.run(async () => { await sleep(100); return 1; });
        // Espera ~100 ms na fila e roda ~100 ms: 200 ms no total, mas só 100 de execução.
        const second = gate.run(async () => { await sleep(100); return 2; });
        await expect(Promise.all([first, second])).resolves.toEqual([1, 2]);
    });

    test('consulta que ignora o interrupt: vaga liberada depois da carência, com log', async () => {
        const logger = silentLogger();
        const gate = createQueryGate({ maxConcurrent: 1, queueMax: 5, timeoutMs: 30, graceMs: 50, logger });
        const stuck = deferred();
        const slow = gate.run(() => stuck.promise); // não escuta o signal
        const next = gate.run(async () => 'liberou');

        await expect(slow).rejects.toMatchObject({ code: 'BIPP_QUERY_TIMEOUT' });
        expect(gate.stats()).toMatchObject({ active: 1, queued: 1 }); // ainda dentro da carência
        await expect(next).resolves.toBe('liberou');
        expect(logger.error).toHaveBeenCalledTimes(1);

        // A consulta presa termina depois: não devolve a vaga duas vezes.
        stuck.resolve('tarde');
        await sleep(0);
        expect(gate.stats()).toMatchObject({ active: 0, queued: 0 });
    });

    test('consulta rápida não deixa timer pendente nem aborta o signal', async () => {
        const gate = createQueryGate({ maxConcurrent: 2, queueMax: 5, timeoutMs: 30, logger: silentLogger() });
        let seenSignal;
        await expect(gate.run(async signal => { seenSignal = signal; return 'ok'; })).resolves.toBe('ok');
        await sleep(60);
        expect(seenSignal.aborted).toBe(false);
    });
});

describe('códigos HTTP no padrão da API (errorHandler)', () => {
    const fakeRes = () => {
        const res = { status: jest.fn(() => res), json: jest.fn(() => res) };
        return res;
    };

    beforeEach(() => jest.spyOn(console, 'error').mockImplementation(() => {}));
    afterEach(() => console.error.mockRestore());

    test('fila cheia → 503 { code: BIPP_BUSY }, sem detalhes internos', async () => {
        const gate = createQueryGate({ maxConcurrent: 1, queueMax: 0, timeoutMs: 5000, logger: silentLogger() });
        const hold = deferred();
        const first = gate.run(() => hold.promise);
        const err = await gate.run(async () => 1).catch(e => e);
        hold.resolve();
        await first;

        const res = fakeRes();
        errorHandler(err, { method: 'GET', originalUrl: '/bipp/acpp/pivot' }, res, () => {});
        expect(res.status).toHaveBeenCalledWith(503);
        const body = res.json.mock.calls[0][0];
        expect(body).toMatchObject({ error: true, code: 'BIPP_BUSY' });
        expect(body).not.toHaveProperty('details');
    });

    test('tempo esgotado → 504 { code: BIPP_QUERY_TIMEOUT }, sem SQL na resposta', async () => {
        const gate = createQueryGate({ maxConcurrent: 1, queueMax: 0, timeoutMs: 10, logger: silentLogger() });
        const err = await gate.run(signal => new Promise((r, reject) => {
            signal.addEventListener('abort', () => reject(new Error('SELECT segredo FROM x')));
        })).catch(e => e);

        const res = fakeRes();
        errorHandler(err, { method: 'GET', originalUrl: '/bipp/gapp/assets' }, res, () => {});
        expect(res.status).toHaveBeenCalledWith(504);
        const body = res.json.mock.calls[0][0];
        expect(body).toMatchObject({ error: true, code: 'BIPP_QUERY_TIMEOUT' });
        expect(JSON.stringify(body)).not.toContain('SELECT');
    });
});
