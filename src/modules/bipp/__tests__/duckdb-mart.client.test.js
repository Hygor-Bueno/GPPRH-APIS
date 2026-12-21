'use strict';

/**
 * `query()` do cliente DuckDB passando pela porta de consultas (D6), com o
 * `@duckdb/node-api` simulado: tempo esgotado chama `interrupt()` na conexão
 * daquela consulta, sai 504, e a conexão só é fechada depois que ela parou.
 * Não abre DuckDB nem lê o mart.
 */

const os = require('node:os');
const path = require('node:path');

const mockDuck = { interrupts: 0, closes: 0, sets: [] };

/** Conexão simulada: `SLOW` só termina quando é interrompida, como o DuckDB. */
function mockConnection() {
    let rejectRunning = null;
    return {
        run: async (sql) => { mockDuck.sets.push(sql); },
        runAndReadAll: (sql) => (sql.includes('SLOW')
            ? new Promise((resolve, reject) => { rejectRunning = reject; })
            : Promise.resolve({ getRowObjectsJS: () => [{ n: 7n, name: 'x' }] })),
        interrupt: () => {
            mockDuck.interrupts += 1;
            if (rejectRunning) rejectRunning(new Error('INTERRUPT Error: Interrupted!'));
        },
        closeSync: () => { mockDuck.closes += 1; },
    };
}

jest.mock('@duckdb/node-api', () => ({
    DuckDBInstance: { create: async () => ({ connect: async () => mockConnection() }) },
}), { virtual: true });

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

describe('duckdb-mart.client — query() com limite (D6)', () => {
    let client;

    beforeAll(() => {
        jest.spyOn(console, 'log').mockImplementation(() => {});
        process.env.BIPP_MART_DIR = path.join(os.tmpdir(), 'bipp-mart-inexistente-teste');
        process.env.BIPP_DUCKDB_TEMP_DIR = path.join(os.tmpdir(), 'bipp-duckdb-teste');
        process.env.BIPP_MAX_CONCURRENT = '1';
        process.env.BIPP_QUEUE_MAX = '1';
        process.env.BIPP_QUERY_TIMEOUT_MS = '1000';
        client = require('../infrastructure/duckdb-mart.client');
    });

    afterAll(() => {
        console.log.mockRestore();
        for (const name of ['BIPP_MART_DIR', 'BIPP_DUCKDB_TEMP_DIR', 'BIPP_MAX_CONCURRENT', 'BIPP_QUEUE_MAX', 'BIPP_QUERY_TIMEOUT_MS']) {
            delete process.env[name];
        }
    });

    test('subida aplica a trava e cria a porta com a configuração validada', async () => {
        await client.getInstance();
        expect(mockDuck.sets).toContain('SET lock_configuration = true');
        expect(client.queryStats()).toEqual({ active: 0, queued: 0, max_concurrent: 1, queue_max: 1, timeout_ms: 1000 });
    });

    test('consulta normal: linhas como objetos, BIGINT vira número, conexão fechada', async () => {
        const closes = mockDuck.closes;
        await expect(client.query('SELECT 1', [])).resolves.toEqual([{ n: 7, name: 'x' }]);
        expect(mockDuck.closes).toBe(closes + 1);
    });

    test('tempo esgotado: interrupt() de verdade, 504, conexão fechada e vaga devolvida', async () => {
        const closes = mockDuck.closes;
        const slow = client.query('SELECT SLOW', []);
        const queued = client.query('SELECT 1', []);
        // fila de 1 já ocupada → a terceira sai 503
        await expect(client.query('SELECT 1', [])).rejects.toMatchObject({ statusCode: 503, code: 'BIPP_BUSY' });

        await expect(slow).rejects.toMatchObject({ statusCode: 504, code: 'BIPP_QUERY_TIMEOUT' });
        expect(mockDuck.interrupts).toBe(1);
        await expect(queued).resolves.toEqual([{ n: 7, name: 'x' }]);
        await sleep(0);
        expect(mockDuck.closes).toBe(closes + 2);
        expect(client.queryStats()).toMatchObject({ active: 0, queued: 0 });
    });

    test('cliente desistiu (H1): query() usa o sinal da requisição, interrupt() de verdade, 499 e conexão fechada', async () => {
        const { EventEmitter } = require('node:events');
        const { bindRequestSignal } = require('../infrastructure/request-signal');
        const interrupts = mockDuck.interrupts;
        const closes = mockDuck.closes;
        const res = new EventEmitter();
        res.writableEnded = false;
        let running;
        bindRequestSignal({}, res, () => { running = client.query('SELECT SLOW', []); });
        await sleep(10);
        res.emit('close');
        await expect(running).rejects.toMatchObject({ statusCode: 499, code: 'BIPP_CANCELLED' });
        expect(mockDuck.interrupts).toBe(interrupts + 1);
        await sleep(0);
        expect(mockDuck.closes).toBe(closes + 1);
        expect(client.queryStats()).toMatchObject({ active: 0, queued: 0 });
    });
});
