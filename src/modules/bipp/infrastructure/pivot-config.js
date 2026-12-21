'use strict';

/**
 * @fileoverview Configuração do pivô paginado do ACPP (D17–D19, 2026-12-18),
 * lida das variáveis de ambiente e validada na SUBIDA do `api-bipp`: valor
 * inválido impede o serviço de subir (mesmo padrão de `parseGateConfig`).
 *
 * | Variável                     | Padrão  | O que é |
 * |------------------------------|---------|---------|
 * | `BIPP_PIVOT_MAX_ROWS`        | 50000   | teto de linhas de um nível; acima → 422 `BIPP_PIVOT_TOO_LARGE` (D18) |
 * | `BIPP_PIVOT_CACHE_ROWS`      | 200000  | linhas guardadas no cache dos níveis (~500 B por linha medidos ≈ 100 MB); precisa caber ao menos um nível no teto |
 * | `BIPP_EXPORT_MAX_CONCURRENT` | 1       | exportações gerando ao mesmo tempo (fila de 2; cheia → 503 `BIPP_BUSY`) |
 * | `BIPP_ACPP_EXPORT_ENABLED`   | false   | liga a rota `/bipp/acpp/pivot/export` (D19: só depois das pendências 3 e 4) |
 *
 * Os padrões de linhas vêm da medição do `performance-bipp` (achado P3 do
 * `09-performance.md`, 2026-12-18): ~500 B por linha no heap; o maior nível
 * isolado (Produto em 9 anos) tem ~31 mil linhas.
 *
 * @module modules/bipp/infrastructure/pivot-config
 */

const { intVar } = require('./query-gate');

const PIVOT_DEFAULTS = Object.freeze({
    maxRows: 50_000,
    cacheRows: 200_000,
    exportMaxConcurrent: 1,
    exportQueueMax: 2,
    exportEnabled: false,
});

const TRUE_VALUES = ['true', '1'];
const FALSE_VALUES = ['false', '0', ''];

/** Chave liga/desliga estrita: só `true`/`1` ligam; valor estranho não sobe (melhor que ligar por engano). */
function flagVar(env, name, fallback) {
    const raw = env[name];
    if (raw === undefined) return fallback;
    const text = String(raw).trim().toLowerCase();
    if (TRUE_VALUES.includes(text)) return true;
    if (FALSE_VALUES.includes(text)) return false;
    throw new Error(`${name} inválido: "${raw}" (use true ou false)`);
}

/**
 * @param {Object} [env=process.env]
 * @returns {{ maxRows: number, cacheRows: number, exportMaxConcurrent: number, exportQueueMax: number,
 *             exportEnabled: boolean }}
 * @throws {Error} variável com valor inválido
 */
function parsePivotConfig(env = process.env) {
    const maxRows = intVar(env, 'BIPP_PIVOT_MAX_ROWS', PIVOT_DEFAULTS.maxRows, 1);
    const cacheRows = intVar(env, 'BIPP_PIVOT_CACHE_ROWS', PIVOT_DEFAULTS.cacheRows, 1);
    // Um nível no teto (+ a linha de total) precisa caber no cache; senão cada
    // página refaria a consulta e a versão antiga daria 409 o tempo todo.
    if (cacheRows < maxRows + 1) {
        throw new Error(`BIPP_PIVOT_CACHE_ROWS (${cacheRows}) precisa ser maior que BIPP_PIVOT_MAX_ROWS (${maxRows})`);
    }
    return {
        maxRows,
        cacheRows,
        exportMaxConcurrent: intVar(env, 'BIPP_EXPORT_MAX_CONCURRENT', PIVOT_DEFAULTS.exportMaxConcurrent, 1),
        exportQueueMax: PIVOT_DEFAULTS.exportQueueMax,
        exportEnabled: flagVar(env, 'BIPP_ACPP_EXPORT_ENABLED', PIVOT_DEFAULTS.exportEnabled),
    };
}

module.exports = { parsePivotConfig, PIVOT_DEFAULTS };
