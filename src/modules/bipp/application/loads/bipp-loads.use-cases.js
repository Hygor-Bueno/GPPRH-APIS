'use strict';

/**
 * @fileoverview Casos de uso da tela "Cargas" (`BIPP_MANAGE`): situação de
 * cada carga do ETL, execuções e log do dia, configuração (liga/desliga,
 * horário, janela de regravação) e "rodar agora".
 *
 * A API não executa nada: grava a configuração e o pedido, e o agendador do
 * ETL no servidor (`bipp-etl-agent`) faz o resto em até ~20 s. Por isso a
 * resposta traz se o agendador está no ar — pedido com ele fora fica na fila.
 *
 * @module modules/bipp/application/loads/bipp-loads.use-cases
 */

const { AppError } = require('../../../../errors/app.error');
const { nextRunAt, loadStatus, agentStatus, RUN_AT_PATTERN } = require('../../domain/bipp-loads.rules');

const MAX_REFRESH_DAYS = 400;

function notFound() {
    return new AppError('Carga não encontrada.', 404, { code: 'BIPP_LOAD_NOT_FOUND' });
}

class BippLoadsUseCases {
    /**
     * @param {Object} deps
     * @param {import('../../infrastructure/mysql-bipp-loads.repository').MysqlBippLoadsRepository} deps.loads
     */
    constructor({ loads }) {
        this.loads = loads;
    }

    /** Cargas com situação, última execução, última boa, a ativa e a próxima. */
    async overview() {
        const [now, loads, runs, agent] = await Promise.all([
            this.loads.now(), this.loads.listLoads(), this.loads.lastRuns(), this.loads.agent(),
        ]);
        const pick = (code, kind) => runs.filter(r => r.load_code === code && r.kind === kind);
        const strip = (run) => {
            if (!run) return null;
            const { kind, ...rest } = run; // eslint-disable-line no-unused-vars
            return rest;
        };

        return {
            now,
            agent: agentStatus(agent),
            loads: loads.map(load => {
                const actives = pick(load.code, 'active');
                const active = actives.find(r => r.status === 'running') || actives[0] || null;
                const [last] = pick(load.code, 'last');
                const [lastOk] = pick(load.code, 'last_ok');
                return {
                    ...load,
                    status: loadStatus(load, { active, last, lastOk }),
                    next_run_at: nextRunAt(load, now, last?.requested_at || null),
                    active_run: strip(active),
                    last_run: strip(last),
                    last_ok_run: strip(lastOk),
                };
            }),
        };
    }

    /** Execuções pedidas num dia (padrão: hoje no relógio do banco). */
    async listRuns({ date, load } = {}) {
        const day = date || (await this.loads.now()).slice(0, 10);
        return { date: day, runs: await this.loads.listRunsOfDay(day, load || null) };
    }

    async getRunLog(id) {
        const run = await this.loads.findRunLog(id);
        if (!run) throw new AppError('Execução não encontrada.', 404, { code: 'BIPP_LOAD_RUN_NOT_FOUND' });
        return run;
    }

    /** body: enabled?, run_at?, refresh_days? */
    async updateLoad(code, body, userId) {
        const load = await this.loads.findLoad(code);
        if (!load) throw notFound();

        const changes = {};
        if (body.enabled !== undefined) changes.enabled = Boolean(body.enabled);
        if (body.run_at !== undefined) {
            if (!RUN_AT_PATTERN.test(String(body.run_at))) {
                throw new AppError('Horário inválido: use HH:MM (00:00 a 23:59).', 400, { code: 'BIPP_LOAD_RUN_AT' });
            }
            changes.run_at = String(body.run_at);
        }
        if (body.refresh_days !== undefined && body.refresh_days !== null) {
            if (load.refresh_days === null) {
                throw new AppError('Esta carga é completa a cada execução: não tem janela de regravação.', 400,
                    { code: 'BIPP_LOAD_NO_REFRESH' });
            }
            const days = Number(body.refresh_days);
            if (!Number.isInteger(days) || days < 1 || days > MAX_REFRESH_DAYS) {
                throw new AppError(`Janela de regravação: de 1 a ${MAX_REFRESH_DAYS} dias.`, 400, { code: 'BIPP_LOAD_REFRESH_DAYS' });
            }
            changes.refresh_days = days;
        }
        if (!Object.keys(changes).length) {
            throw new AppError('Nada para alterar.', 400, { code: 'BIPP_LOAD_NO_CHANGES' });
        }

        if (!(await this.loads.updateLoad(code, changes, userId))) throw notFound();
        return this.loads.findLoad(code);
    }

    /** "Rodar agora": entra na fila do agendador, se a carga já não estiver lá. */
    async requestRun(code, userId) {
        const load = await this.loads.findLoad(code);
        if (!load) throw notFound();
        const id = await this.loads.queueManual(code, userId);
        if (id === null) {
            throw new AppError('Esta carga já está na fila ou rodando.', 409, { code: 'BIPP_LOAD_BUSY' });
        }
        return { id, load_code: code, status: 'queued' };
    }

    /** Cancela um pedido que ainda não começou (carga rodando não se interrompe pela tela). */
    async cancelRun(id, userId) {
        if (!(await this.loads.cancelQueued(id, userId))) {
            throw new AppError('Só dá para cancelar execução que ainda está na fila.', 409, { code: 'BIPP_LOAD_NOT_QUEUED' });
        }
        return { id, status: 'cancelled' };
    }
}

module.exports = { BippLoadsUseCases, MAX_REFRESH_DAYS };
