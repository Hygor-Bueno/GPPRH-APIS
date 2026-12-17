'use strict';

/**
 * @fileoverview Controller BIPP — saúde do serviço e versão de cada dataset.
 *
 * Público de propósito (healthcheck do container e do Apache): devolve só se o
 * DuckDB subiu, a versão e a data dos dados de cada dataset, se o contrato de
 * schema combina com a API (D2) e quantas consultas estão rodando/na fila (D6)
 * — nenhum dado de negócio.
 *
 * Contrato incompatível NÃO derruba o health: o `status` continua `ok` (o
 * processo está de pé) e o dataset aparece com `schema: 'mismatch'`.
 *
 * @module modules/bipp/controllers/bipp-health.controller
 */

const { respond } = require('../../../utils/respond');
const { getInstance, listDatasets, readManifest, queryStats } = require('../infrastructure/duckdb-mart.client');
const { checkSchema } = require('../domain/bipp-schema.rules');

/**
 * GET /bipp/health
 * 200 com `status: ok` se o DuckDB está de pé e há ao menos um dataset;
 * `status: empty` se o mart ainda não foi publicado.
 *
 * Por dataset: `version` (= `generated_at`, a chave do cache, como antes),
 * `manifest_version`, `schema_version` e `data_ate` (null no manifesto antigo)
 * e `schema` (`ok` | `legacy` | `mismatch`).
 */
async function getHealth(req, res) {
    await getInstance();
    const datasets = {};
    for (const name of listDatasets()) {
        const manifest = await readManifest(name);
        datasets[name] = {
            version: manifest?.generated_at ?? null,
            tables: manifest?.tables ? Object.keys(manifest.tables).length : 0,
            manifest_version: manifest?.version ?? null,
            schema_version: manifest?.schema_version ?? null,
            data_ate: manifest?.data_ate ?? null,
            schema: manifest ? checkSchema(name, manifest).status : null,
        };
    }
    const status = Object.keys(datasets).length ? 'ok' : 'empty';
    return respond.ok(res, { status, datasets, queries: queryStats() });
}

module.exports = { getHealth };
