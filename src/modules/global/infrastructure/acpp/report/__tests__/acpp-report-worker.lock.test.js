'use strict';

/**
 * Trava do worker do ACPP contra um MySQL em memória: sessões, `GET_LOCK`,
 * `KILL`, `Uptime` e queda de rede em que o fechamento do Node não chega ao
 * servidor (a sessão fica viva segurando a trava — o incidente de 08/12/2026).
 */

const { AcppReportWorkerLock, ER_NO_SUCH_THREAD } = require('../acpp-report-worker.lock');

const LOCK = 'acpp_report_worker';

function timeoutError() {
    const error = new Error('Query inactivity timeout');
    error.code = 'PROTOCOL_SEQUENCE_TIMEOUT';
    return error;
}

function sqlError(errno, message) {
    const error = new Error(message);
    error.errno = errno;
    error.sqlState = 'HY000';
    return error;
}

/** Servidor MySQL de mentira: só o que a trava usa. */
class FakeMysql {
    constructor(clock) {
        this.clock = clock;
        this.startedAt = clock.t - 3600 * 1000;
        this.nextId = 100;
        this.sessions = new Set();
        this.holder = null;
        this.queries = [];
        this.networkDown = false;
    }

    open() {
        const id = this.nextId++;
        this.sessions.add(id);
        return id;
    }

    end(id) {
        this.sessions.delete(id);
        if (this.holder === id) this.holder = null;
    }

    restart() {
        this.sessions.clear();
        this.holder = null;
        this.startedAt = this.clock.t;
        this.nextId = 100;
    }

    exec(id, sql, params) {
        this.queries.push({ id, sql, params });
        if (sql.startsWith('SELECT IS_USED_LOCK(?) = CONNECTION_ID()')) {
            return [[{ mine: this.holder === null ? null : Number(this.holder === id) }]];
        }
        if (sql.startsWith('SELECT GET_LOCK')) {
            if (this.holder === null || this.holder === id) {
                this.holder = id;
                return [[{ ok: 1, id }]];
            }
            return [[{ ok: 0, id }]];
        }
        if (sql.startsWith('SELECT IS_USED_LOCK(?) AS holder')) return [[{ holder: this.holder }]];
        if (sql.startsWith('SHOW GLOBAL STATUS')) {
            return [[{ Variable_name: 'Uptime', Value: String(Math.floor((this.clock.t - this.startedAt) / 1000)) }]];
        }
        if (sql === 'KILL ?') {
            if (!this.sessions.has(params[0])) throw sqlError(ER_NO_SUCH_THREAD, `Unknown thread id: ${params[0]}`);
            this.end(params[0]);
            return [{ affectedRows: 0 }];
        }
        throw new Error(`SQL inesperado: ${sql}`);
    }

    kills() {
        return this.queries.filter(q => q.sql === 'KILL ?').map(q => q.params[0]);
    }
}

/** Conexão do pool: a rede pode cair só para ela (`dead`) ou para todas. */
class FakeConn {
    constructor(server) {
        this.server = server;
        this.threadId = server.open();
        this.dead = false;
        this.released = false;
        this.destroyed = false;
        this.loseReplyOf = null;
    }

    get offline() {
        return this.dead || this.server.networkDown;
    }

    async query(sql, params = []) {
        if (this.destroyed) throw new Error('conexão já destruída');
        if (this.offline) throw timeoutError();
        const result = this.server.exec(this.threadId, sql, params);
        if (this.loseReplyOf && sql.startsWith(this.loseReplyOf)) throw timeoutError();
        return result;
    }

    release() { this.released = true; }

    destroy() {
        this.destroyed = true;
        // Sem rede, o FIN não chega: a sessão continua viva no servidor.
        if (!this.offline) this.server.end(this.threadId);
    }
}

function setup() {
    const clock = { t: 1_000_000 };
    const server = new FakeMysql(clock);
    const conns = [];
    const pool = {
        hooks: [],
        async getConnection() {
            if (server.networkDown) throw new Error('connect ENETUNREACH 10.10.10.99:3306');
            const conn = new FakeConn(server);
            this.hooks.forEach(hook => hook(conn));
            conns.push(conn);
            return conn;
        },
    };
    const logger = { warn: jest.fn() };
    const lock = new AcppReportWorkerLock({ pool, name: LOCK, logger, tag: '[t]', now: () => clock.t });
    const warnings = () => logger.warn.mock.calls.map(c => c[0]).join('\n');
    return { clock, server, conns, pool, lock, logger, warnings };
}

describe('AcppReportWorkerLock', () => {
    test('obtém a trava uma vez e depois só confere a mesma conexão', async () => {
        const { lock, server, conns } = setup();

        expect(await lock.ensure()).toEqual({ held: true, acquired: true });
        expect(server.holder).toBe(conns[0].threadId);
        expect(lock.connectionId).toBe(conns[0].threadId);

        expect(await lock.ensure()).toEqual({ held: true, acquired: false });
        expect(conns).toHaveLength(1);
    });

    test('queda de rede: a sessão antiga fica viva com a trava e é encerrada com KILL ao voltar', async () => {
        const { lock, server, conns, clock, warnings } = setup();
        await lock.ensure();
        const oldId = conns[0].threadId;

        // 23:04 — a rede cai: a conferência estoura o timeout, o Node fecha o
        // socket, mas o servidor não fica sabendo.
        server.networkDown = true;
        await expect(lock.ensure()).rejects.toThrow('ENETUNREACH');
        expect(conns[0].destroyed).toBe(true);
        expect(server.holder).toBe(oldId);

        // Ciclos com a rede fora continuam falhando sem perder o id guardado.
        clock.t += 120_000;
        await expect(lock.ensure()).rejects.toThrow('ENETUNREACH');

        // 23:07 — a rede volta: o próximo ciclo mata a órfã e pega a trava.
        server.networkDown = false;
        clock.t += 60_000;
        expect(await lock.ensure()).toEqual({ held: true, acquired: true });

        const newConn = conns[1];
        expect(server.kills()).toEqual([oldId]);
        expect(server.holder).toBe(newConn.threadId);
        expect(lock.connectionId).toBe(newConn.threadId);
        expect(server.sessions.has(oldId)).toBe(false);
        expect(warnings()).toMatch(/conexão da trava caiu/);
        expect(warnings()).toMatch(new RegExp(`sessão ${oldId} .*KILL`));
        expect(warnings()).not.toMatch(/outro worker/);
    });

    test('nunca mata sessão que este processo não guardou (outro worker de verdade)', async () => {
        const { lock, server, conns, warnings } = setup();
        const other = server.open();
        server.holder = other;

        expect(await lock.ensure()).toEqual({ held: false, acquired: false });
        expect(server.kills()).toEqual([]);
        expect(server.holder).toBe(other);
        expect(conns[0].released).toBe(true);
        expect(warnings()).toMatch(new RegExp(`outro worker está com a fila \\(sessão ${other}`));
    });

    test('depois de perder a trava, não mata outro worker que a pegou legitimamente', async () => {
        const { lock, server, conns } = setup();
        await lock.ensure();
        const oldId = conns[0].threadId;

        server.networkDown = true;
        await expect(lock.ensure()).rejects.toThrow('ENETUNREACH');

        // Enquanto a rede está fora, a órfã cai sozinha (keepalive do
        // servidor) e outro worker pega a trava.
        server.end(oldId);
        const other = server.open();
        server.holder = other;
        server.networkDown = false;

        expect(await lock.ensure()).toEqual({ held: false, acquired: false });
        expect(server.kills()).toEqual([]);
        expect(server.holder).toBe(other);
    });

    test('rede boa: fechar a conexão já solta a trava e não há KILL', async () => {
        const { lock, server, conns } = setup();
        await lock.ensure();

        // A trava some da sessão (ex.: RELEASE_LOCK por fora); a conferência
        // falha "limpa" e o destroy chega ao servidor.
        server.holder = null;
        expect(await lock.ensure()).toEqual({ held: true, acquired: true });
        expect(server.kills()).toEqual([]);
        expect(conns[0].destroyed).toBe(true);
        expect(server.holder).toBe(conns[1].threadId);
    });

    test('MySQL reiniciou e o id guardado foi reaproveitado: não mata', async () => {
        const { lock, server, conns, clock, warnings } = setup();
        await lock.ensure();
        const oldId = conns[0].threadId;

        server.networkDown = true;
        await expect(lock.ensure()).rejects.toThrow('ENETUNREACH');

        // O servidor reinicia; o id antigo volta a existir em outra conexão,
        // que é quem segura a trava agora (outro worker).
        clock.t += 300_000;
        server.restart();
        clock.t += 30_000;
        server.networkDown = false;
        const reused = server.open();
        expect(reused).toBe(oldId);
        server.holder = reused;

        expect(await lock.ensure()).toEqual({ held: false, acquired: false });
        expect(server.kills()).toEqual([]);
        expect(server.holder).toBe(reused);
        expect(warnings()).toMatch(/MySQL reiniciou/);

        // O id foi esquecido: nos ciclos seguintes vira "outro worker".
        expect(await lock.ensure()).toEqual({ held: false, acquired: false });
        expect(server.kills()).toEqual([]);
        expect(warnings()).toMatch(new RegExp(`outro worker está com a fila \\(sessão ${reused}`));
    });

    test('resposta do GET_LOCK perdida: a sessão que ganhou a trava é guardada, descartada e depois morta', async () => {
        const { lock, server, conns, pool } = setup();
        let first = true;
        pool.hooks.push((conn) => {
            if (!first) return;
            first = false;
            conn.loseReplyOf = 'SELECT GET_LOCK';
            // Depois de a resposta se perder, a rede dessa conexão também cai.
            const original = conn.query.bind(conn);
            conn.query = async (...args) => {
                try { return await original(...args); } catch (error) { conn.dead = true; throw error; }
            };
        });

        await expect(lock.ensure()).rejects.toThrow('Query inactivity timeout');
        const lostId = conns[0].threadId;
        expect(server.holder).toBe(lostId);
        expect(conns[0].destroyed).toBe(true);
        expect(conns[0].released).toBe(false);

        expect(await lock.ensure()).toEqual({ held: true, acquired: true });
        expect(server.kills()).toEqual([lostId]);
        expect(server.holder).toBe(conns[1].threadId);
    });

    test('KILL numa sessão que acabou de morrer sozinha: pede a trava de novo mesmo assim', async () => {
        const { lock, server, conns } = setup();
        await lock.ensure();
        const oldId = conns[0].threadId;
        server.networkDown = true;
        await expect(lock.ensure()).rejects.toThrow();
        server.networkDown = false;

        // Entre o IS_USED_LOCK e o KILL a sessão termina por conta própria.
        const exec = server.exec.bind(server);
        server.exec = (id, sql, params) => {
            if (sql === 'KILL ?') server.end(params[0]);
            return exec(id, sql, params);
        };

        expect(await lock.ensure()).toEqual({ held: true, acquired: true });
        expect(server.kills()).toEqual([oldId]);
        expect(server.holder).toBe(conns[1].threadId);
    });

    test('KILL recusado pelo MySQL: não fica com a trava e tenta no próximo ciclo', async () => {
        const { lock, server, conns, warnings } = setup();
        await lock.ensure();
        const oldId = conns[0].threadId;
        server.networkDown = true;
        await expect(lock.ensure()).rejects.toThrow();
        server.networkDown = false;

        const exec = server.exec.bind(server);
        server.exec = (id, sql, params) => {
            if (sql === 'KILL ?') {
                server.queries.push({ id, sql, params });
                throw sqlError(1095, `You are not owner of thread ${params[0]}`);
            }
            return exec(id, sql, params);
        };

        expect(await lock.ensure()).toEqual({ held: false, acquired: false });
        expect(server.holder).toBe(oldId);
        expect(conns[1].released).toBe(true);
        expect(warnings()).toMatch(/não consegui encerrar/);
        expect(warnings()).toMatch(/perdida por este worker\) ainda segura a trava/);

        // O id continua guardado: com o KILL voltando a funcionar, resolve.
        server.exec = exec;
        expect(await lock.ensure()).toEqual({ held: true, acquired: true });
        expect(server.holder).toBe(conns[2].threadId);
    });

    test('release fecha a conexão da trava', async () => {
        const { lock, server, conns } = setup();
        await lock.ensure();
        lock.release();
        expect(conns[0].destroyed).toBe(true);
        expect(server.holder).toBeNull();
        expect(lock.connectionId).toBeNull();
        expect(() => lock.release()).not.toThrow();
    });
});
