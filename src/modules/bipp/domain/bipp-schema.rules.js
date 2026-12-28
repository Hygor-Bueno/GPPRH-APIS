'use strict';

/**
 * @fileoverview Contrato de schema entre o mart (ETL `gipp-bipp-etl`) e a API
 * (decisão D2, 2026-12-17).
 *
 * O ETL grava no manifesto do mart `schema_version` = "MAJOR.MINOR.PATCH":
 * - coluna NOVA → MINOR (compatível: a API ignora);
 * - coluna removida/renomeada, tipo alterado ou tabela removida → MAJOR
 *   (exige mudar ETL e API na mesma janela).
 *
 * A API declara aqui, e só aqui, o MAJOR que o código entende. Mudou o MAJOR
 * no ETL sem mudar este mapa → as rotas daquele dataset respondem 503
 * `BIPP_SCHEMA_MISMATCH` (ver `application/schema-guard.js`).
 *
 * Funções puras, sem log nem erro HTTP.
 *
 * @module modules/bipp/domain/bipp-schema.rules
 */

/** MAJOR do `schema_version` que este código entende, por dataset. */
const EXPECTED_SCHEMA_MAJOR = Object.freeze({
    gapp: 1,
    acpp: 1,
    cbpp: 1,
});

/** "1", "1.0" ou "1.0.0" (o ETL grava sempre os três números). */
const SCHEMA_VERSION_PATTERN = /^(\d+)(?:\.\d+){0,2}$/;

/**
 * Compara o `schema_version` do manifesto com o MAJOR esperado.
 *
 * - `legacy`: manifesto no formato antigo, sem `schema_version` (o que está no
 *   servidor antes do deploy do ETL novo) — serve normalmente;
 * - `ok`: MAJOR igual ao esperado;
 * - `mismatch`: MAJOR diferente, `schema_version` em formato inválido ou
 *   dataset sem MAJOR declarado aqui.
 *
 * @param {string} dataset
 * @param {Object|null} manifest
 * @returns {{ status: 'ok'|'legacy'|'mismatch', expected: number|null, received: string|null }}
 */
function checkSchema(dataset, manifest) {
    const expected = Object.prototype.hasOwnProperty.call(EXPECTED_SCHEMA_MAJOR, dataset)
        ? EXPECTED_SCHEMA_MAJOR[dataset]
        : null;
    const raw = manifest ? manifest.schema_version : undefined;
    if (raw === undefined || raw === null) return { status: 'legacy', expected, received: null };

    const received = String(raw);
    const match = typeof raw === 'string' ? SCHEMA_VERSION_PATTERN.exec(raw.trim()) : null;
    if (!match || expected === null || Number(match[1]) !== expected) {
        return { status: 'mismatch', expected, received };
    }
    return { status: 'ok', expected, received };
}

module.exports = { EXPECTED_SCHEMA_MAJOR, SCHEMA_VERSION_PATTERN, checkSchema };
