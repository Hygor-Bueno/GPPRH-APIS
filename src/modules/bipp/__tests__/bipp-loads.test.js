/**
 * Tela "Cargas": regras de situação/próxima execução e casos de uso com
 * repositório em memória — nunca o banco real.
 */

const { nextDay, nextRunAt, loadStatus, agentStatus } = require('../domain/bipp-loads.rules');
const { BippLoadsUseCases } = require('../application/loads/bipp-loads.use-cases');

const ACPP = { code: 'acpp', name: 'ACPP', enabled: true, run_at: '05:00', refresh_days: 30 };
const GAPP = { code: 'gapp', name: 'GAPP', enabled: true, run_at: '03:00', refresh_days: null };

describe('nextRunAt', () => {
    test('vira o mês e o ano', () => {
        expect(nextDay('2026-12-31')).toBe('2027-01-01');
        expect(nextDay('2028-02-28')).toBe('2028-02-29');
    });

    test.each([
        ['antes do horário = hoje', '2026-12-17 04:59:00', null, '2026-12-17 05:00:00'],
        ['passou e já pediu hoje = amanhã', '2026-12-17 10:00:00', '2026-12-17 05:00:01', '2026-12-18 05:00:00'],
        ['passou e não pediu = agora', '2026-12-17 10:00:00', '2026-12-16 05:00:00', '2026-12-17 10:00:00'],
        ['nunca rodou e passou = agora', '2026-12-17 10:00:00', null, '2026-12-17 10:00:00'],
    ])('%s', (_, now, last, expected) => {
        expect(nextRunAt(ACPP, now, last)).toBe(expected);
    });

    test('desligada não tem próxima', () => {
        expect(nextRunAt({ ...ACPP, enabled: false }, '2026-12-17 04:00:00', null)).toBeNull();
    });
});

describe('loadStatus', () => {
    const ok = { status: 'ok', age_seconds: 3600 };
    test.each([
        ['rodando vence tudo', ACPP, { active: { status: 'running' }, last: { status: 'error' }, lastOk: ok }, 'running'],
        ['na fila', ACPP, { active: { status: 'queued' }, last: ok, lastOk: ok }, 'queued'],
        ['última com erro', ACPP, { active: null, last: { status: 'error' }, lastOk: ok }, 'error'],
        ['interrompida conta como erro', ACPP, { active: null, last: { status: 'interrupted' }, lastOk: ok }, 'error'],
        ['desligada', { ...ACPP, enabled: false }, { active: null, last: ok, lastOk: ok }, 'off'],
        ['sem carga boa há mais de 26 h', ACPP, { active: null, last: ok, lastOk: { status: 'ok', age_seconds: 27 * 3600 } }, 'late'],
        ['nunca rodou', ACPP, { active: null, last: null, lastOk: null }, 'late'],
        ['tudo certo', ACPP, { active: null, last: ok, lastOk: ok }, 'ok'],
    ])('%s', (_, load, runs, expected) => {
        expect(loadStatus(load, runs)).toBe(expected);
    });
});

describe('agentStatus', () => {
    test('sinal recente = no ar; velho ou nenhum = fora', () => {
        expect(agentStatus({ last_seen: 'x', host: 'h', age_seconds: 30 }).online).toBe(true);
        expect(agentStatus({ last_seen: 'x', host: 'h', age_seconds: 600 }).online).toBe(false);
        expect(agentStatus(null).online).toBe(false);
    });
});

function memoryRepo() {
    const loads = { acpp: { ...ACPP }, gapp: { ...GAPP } };
    const runs = [];
    return {
        runs,
        loads,
        now: jest.fn(async () => '2026-12-17 10:00:00'),
        listLoads: jest.fn(async () => Object.values(loads)),
        findLoad: jest.fn(async code => (loads[code] ? { ...loads[code] } : null)),
        lastRuns: jest.fn(async () => runs),
        agent: jest.fn(async () => ({ last_seen: '2026-12-17 09:59:50', host: 'h', age_seconds: 10 })),
        listRunsOfDay: jest.fn(async () => []),
        findRunLog: jest.fn(async id => (id === 7 ? { id: 7, load_code: 'acpp', status: 'ok', log: 'linha' } : null)),
        updateLoad: jest.fn(async (code, changes) => { Object.assign(loads[code], changes); return true; }),
        queueManual: jest.fn(async code => (runs.some(r => r.load_code === code && r.kind === 'active') ? null : 42)),
        cancelQueued: jest.fn(async id => id === 42),
    };
}

describe('BippLoadsUseCases', () => {
    test('overview junta situação, última, ativa e próxima', async () => {
        const repo = memoryRepo();
        repo.runs.push(
            { kind: 'last', load_code: 'acpp', status: 'ok', requested_at: '2026-12-17 05:00:05', age_seconds: 3000 },
            { kind: 'last_ok', load_code: 'acpp', status: 'ok', requested_at: '2026-12-17 05:00:05', age_seconds: 3000 },
            { kind: 'active', load_code: 'gapp', status: 'queued', requested_at: '2026-12-17 09:59:00' },
            { kind: 'active', load_code: 'gapp', status: 'running', requested_at: '2026-12-17 03:00:00' },
        );
        const result = await new BippLoadsUseCases({ loads: repo }).overview();
        const acpp = result.loads.find(l => l.code === 'acpp');
        const gapp = result.loads.find(l => l.code === 'gapp');

        expect(result.agent.online).toBe(true);
        expect(acpp.status).toBe('ok');
        expect(acpp.next_run_at).toBe('2026-12-18 05:00:00');
        expect(acpp.last_run).not.toHaveProperty('kind');
        expect(gapp.status).toBe('running');
        expect(gapp.active_run.status).toBe('running');
    });

    test('runs do dia: sem data usa hoje do banco', async () => {
        const repo = memoryRepo();
        const result = await new BippLoadsUseCases({ loads: repo }).listRuns({});
        expect(result.date).toBe('2026-12-17');
        expect(repo.listRunsOfDay).toHaveBeenCalledWith('2026-12-17', null);
    });

    test('log de execução que não existe = 404', async () => {
        const uc = new BippLoadsUseCases({ loads: memoryRepo() });
        await expect(uc.getRunLog(1)).rejects.toMatchObject({ statusCode: 404 });
        await expect(uc.getRunLog(7)).resolves.toMatchObject({ log: 'linha' });
    });

    describe('updateLoad', () => {
        test('grava só os campos conhecidos', async () => {
            const repo = memoryRepo();
            await new BippLoadsUseCases({ loads: repo }).updateLoad('acpp', { enabled: false, run_at: '06:30', refresh_days: 45, name: 'x' }, 9);
            expect(repo.updateLoad).toHaveBeenCalledWith('acpp', { enabled: false, run_at: '06:30', refresh_days: 45 }, 9);
        });

        test.each([
            ['carga que não existe', 'xpto', { enabled: true }, 404],
            ['horário inválido', 'acpp', { run_at: '25:00' }, 400],
            ['janela em carga completa', 'gapp', { refresh_days: 10 }, 400],
            ['janela fora do limite', 'acpp', { refresh_days: 0 }, 400],
            ['nada para alterar', 'acpp', {}, 400],
        ])('%s', async (_, code, body, status) => {
            const uc = new BippLoadsUseCases({ loads: memoryRepo() });
            await expect(uc.updateLoad(code, body, 9)).rejects.toMatchObject({ statusCode: status });
        });
    });

    test('rodar agora: 409 se já está na fila ou rodando', async () => {
        const repo = memoryRepo();
        const uc = new BippLoadsUseCases({ loads: repo });
        await expect(uc.requestRun('acpp', 9)).resolves.toMatchObject({ id: 42, status: 'queued' });
        repo.runs.push({ kind: 'active', load_code: 'acpp', status: 'queued' });
        await expect(uc.requestRun('acpp', 9)).rejects.toMatchObject({ statusCode: 409 });
        await expect(uc.requestRun('xpto', 9)).rejects.toMatchObject({ statusCode: 404 });
    });

    test('cancelar: só o que está na fila', async () => {
        const uc = new BippLoadsUseCases({ loads: memoryRepo() });
        await expect(uc.cancelRun(42, 9)).resolves.toEqual({ id: 42, status: 'cancelled' });
        await expect(uc.cancelRun(43, 9)).rejects.toMatchObject({ statusCode: 409 });
    });
});
