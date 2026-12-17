'use strict';

/**
 * @fileoverview Guarda do contrato de schema do mart (decisão D2, 2026-12-17)
 * na leitura do manifesto pelas rotas de dado.
 *
 * - Manifesto antigo, sem `schema_version`: serve normalmente e avisa no log
 *   UMA vez por dataset (compatibilidade com o servidor antes do deploy do
 *   ETL novo).
 * - MAJOR diferente do esperado (`domain/bipp-schema.rules.js`): 503
 *   `BIPP_SCHEMA_MISMATCH` só nas rotas daquele dataset. O processo continua de
 *   pé; o outro dataset, o menu e o `/bipp/health` não passam por aqui.
 *   O erro vai ao log uma vez por (dataset, versão recebida); cada 503 ainda
 *   aparece no log do `errorHandler`.
 *
 * Não existe "versão anterior" para servir no lugar (o mart é trocado no
 * lugar; o `_prev` do ETL é rollback manual), por isso 503 e não fallback.
 *
 * @module modules/bipp/application/schema-guard
 */

const { AppError } = require('../../../errors/app.error');
const { checkSchema } = require('../domain/bipp-schema.rules');

/**
 * @param {Object} [options]
 * @param {{ warn: Function, error: Function }} [options.logger]
 * @returns {(dataset: string, manifest: Object|null) => Object|null}
 *   devolve o próprio manifesto, ou lança 503 `BIPP_SCHEMA_MISMATCH`
 */
function createSchemaGuard({ logger = console } = {}) {
    const logged = new Set();
    const once = (key, write) => {
        if (logged.has(key)) return;
        logged.add(key);
        write();
    };

    return function assertSchema(dataset, manifest) {
        if (!manifest) return manifest; // não publicado: a rota já responde `version: null`

        const result = checkSchema(dataset, manifest);

        if (result.status === 'legacy') {
            once(`legacy:${dataset}`, () => logger.warn(
                `[bipp] manifesto de ${dataset} sem schema_version (formato antigo): servindo sem conferir o contrato`,
            ));
            return manifest;
        }

        if (result.status === 'mismatch') {
            const detail = `${dataset}: schema_version "${result.received}", MAJOR esperado ${result.expected ?? 'não declarado'}`;
            once(`mismatch:${dataset}:${result.received}`, () => logger.error(
                `[bipp] contrato do mart incompatível — ${detail}. Rotas de ${dataset} respondem 503 até ETL e API voltarem a combinar.`,
            ));
            throw new AppError(
                'Os dados deste app foram publicados numa versão que o BI ainda não reconhece. Avise a TI.',
                503,
                { code: 'BIPP_SCHEMA_MISMATCH', details: { message: detail } },
            );
        }

        return manifest;
    };
}

module.exports = { createSchemaGuard };
