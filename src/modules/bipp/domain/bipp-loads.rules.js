'use strict';

/**
 * @fileoverview Regras da tela "Cargas": situação de cada carga e quando ela
 * roda de novo. Funções puras sobre textos 'YYYY-MM-DD HH:MM:SS' no relógio
 * do MySQL — o mesmo do agendador do ETL (`gipp_bipp_etl/agent.py`), que
 * enfileira a carga quando o horário do dia passa e ela ainda não foi pedida.
 *
 * @module modules/bipp/domain/bipp-loads.rules
 */

/** Sem carga boa há mais que isso = atrasada (um dia + folga para a carga longa). */
const LATE_AFTER_SECONDS = 26 * 3600;
/** O agendador dá sinal a cada ~20 s (10 s durante a carga); 2 min sem sinal = fora do ar. */
const AGENT_OFFLINE_AFTER_SECONDS = 120;

const RUN_AT_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

/** '2026-12-17' + 1 dia, sem fuso no meio. */
function nextDay(date) {
    const d = new Date(`${date}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + 1);
    return d.toISOString().slice(0, 10);
}

/**
 * Próxima execução agendada, ou null se a carga está desligada.
 * Horário de hoje que já passou e ainda não foi pedido = o agendador pega já
 * (`now`); já pedido hoje = amanhã no mesmo horário.
 *
 * @param {{ enabled: boolean, run_at: string }} load
 * @param {string} now                       relógio do MySQL
 * @param {string|null} lastRequestedAt      pedido mais recente da carga
 */
function nextRunAt(load, now, lastRequestedAt) {
    if (!load.enabled || !RUN_AT_PATTERN.test(load.run_at)) return null;
    const today = now.slice(0, 10);
    const due = `${today} ${load.run_at}:00`;
    if (now < due) return due;
    if (lastRequestedAt && lastRequestedAt >= due) return `${nextDay(today)} ${load.run_at}:00`;
    return now;
}

/**
 * Situação da carga, na ordem em que importa para quem olha a tela:
 * rodando > na fila > erro na última > atrasada > desligada > ok.
 *
 * @returns {'running'|'queued'|'error'|'late'|'off'|'ok'}
 */
function loadStatus(load, { active, last, lastOk }) {
    if (active?.status === 'running') return 'running';
    if (active?.status === 'queued') return 'queued';
    if (last && (last.status === 'error' || last.status === 'interrupted')) return 'error';
    if (!load.enabled) return 'off';
    if (!lastOk || lastOk.age_seconds == null || lastOk.age_seconds > LATE_AFTER_SECONDS) return 'late';
    return 'ok';
}

function agentStatus(agent) {
    if (!agent) return { online: false, last_seen: null, host: null };
    return {
        online: agent.age_seconds != null && agent.age_seconds <= AGENT_OFFLINE_AFTER_SECONDS,
        last_seen: agent.last_seen,
        host: agent.host,
    };
}

module.exports = {
    LATE_AFTER_SECONDS, AGENT_OFFLINE_AFTER_SECONDS, RUN_AT_PATTERN,
    nextDay, nextRunAt, loadStatus, agentStatus,
};
