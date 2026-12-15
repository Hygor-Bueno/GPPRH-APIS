'use strict';

/**
 * @fileoverview Controller BIPP — saúde do serviço e versão de cada dataset.
 *
 * Público de propósito (healthcheck do container e do Apache): devolve só se o
 * DuckDB subiu e a data da última carga de cada dataset — nenhum dado de negócio.
 *
 * @module modules/bipp/controllers/bipp-health.controller
 */

const { respond } = require('../../../utils/respond');
const { getInstance, listDatasets, readManifest } = require('../infrastructure/duckdb-mart.client');

/**
 * GET /bipp/health
 * 200 com `status: ok` se o DuckDB está de pé e há ao menos um dataset;
 * `status: empty` se o mart ainda não foi publicado.
 */
async function getHealth(req, res) {
    await getInstance();
    const datasets = {};
    for (const name of listDatasets()) {
        const manifest = await readManifest(name);
        datasets[name] = {
            version: manifest?.generated_at ?? null,
            tables: manifest?.tables ? Object.keys(manifest.tables).length : 0,
        };
    }
    const status = Object.keys(datasets).length ? 'ok' : 'empty';
    return respond.ok(res, { status, datasets });
}

module.exports = { getHealth };
