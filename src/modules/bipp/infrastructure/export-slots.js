'use strict';

/**
 * @fileoverview Vagas da exportação do pivô (D19): no máximo
 * `BIPP_EXPORT_MAX_CONCURRENT` planilhas sendo geradas ao mesmo tempo no
 * processo (padrão 1) e uma fila curta (2). Fila cheia → 503 `BIPP_BUSY`, na
 * hora. Quem desiste na fila (fechou a aba) sai dela sem gerar nada.
 *
 * Separado da porta das consultas (`query-gate.js`) de propósito: a consulta
 * do nível passa pela porta do DuckDB (com o timeout de 15 s); a vaga daqui
 * protege a CPU do único processo do `api-bipp` enquanto o arquivo é escrito,
 * e o envio não tem o timeout de consulta.
 *
 * @module modules/bipp/infrastructure/export-slots
 */

const { AppError } = require('../../../errors/app.error');
const { cancelledError } = require('./query-gate');

function exportBusyError() {
    return new AppError(
        'Há outras exportações sendo geradas neste momento. Tente de novo em alguns segundos.',
        503,
        { code: 'BIPP_BUSY', details: { message: 'fila de exportações cheia' } },
    );
}

/**
 * @param {{ maxConcurrent: number, queueMax: number }} options
 */
function createExportSlots({ maxConcurrent, queueMax }) {
    let active = 0;
    /** @type {Array<{ grant: () => void }>} */
    const waiting = [];

    /** Devolve a vaga: passa direto ao primeiro da fila, ou libera. */
    function release() {
        const next = waiting.shift();
        if (next) next.grant();
        else active -= 1;
    }

    /** Função que devolve a vaga uma vez só (chamar no `finally`). */
    function releaser() {
        let done = false;
        return () => {
            if (done) return;
            done = true;
            release();
        };
    }

    /**
     * @param {AbortSignal|null} [signal] - sinal da requisição
     * @returns {Promise<() => void>} função que devolve a vaga
     * @throws {AppError} 503 `BIPP_BUSY` (fila cheia) ou 499 `BIPP_CANCELLED`
     */
    function acquire(signal = null) {
        if (signal?.aborted) return Promise.reject(cancelledError());
        if (active < maxConcurrent) {
            active += 1;
            return Promise.resolve(releaser());
        }
        if (waiting.length >= queueMax) return Promise.reject(exportBusyError());
        return new Promise((resolve, reject) => {
            const entry = {
                grant: () => {
                    signal?.removeEventListener('abort', onAbort);
                    resolve(releaser());
                },
            };
            function onAbort() {
                const index = waiting.indexOf(entry);
                if (index === -1) return;
                waiting.splice(index, 1);
                reject(cancelledError());
            }
            signal?.addEventListener('abort', onAbort, { once: true });
            waiting.push(entry);
        });
    }

    return { acquire, stats: () => ({ active, queued: waiting.length }) };
}

module.exports = { createExportSlots };
