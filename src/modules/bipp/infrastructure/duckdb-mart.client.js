'use strict';

/**
 * @fileoverview Cliente DuckDB do BIPP — lê o mart Parquet gerado pelo ETL
 * (`gipp-bipp-etl`), em memória e trancado.
 *
 * O ETL roda no host (timer systemd das 3h) e grava em
 * `/srv/gipp-analytics/data/mart/<dataset>/*.parquet`, que chega aqui como
 * bind mount SOMENTE LEITURA em `BIPP_MART_DIR` (padrão `/data/mart`).
 *
 * ─── A trava ──────────────────────────────────────────────────────────────────
 * Configurada uma vez, na inicialização, e depois congelada
 * (`lock_configuration`). A ORDEM importa:
 *   1. limites de memória e threads — o processo divide a máquina com o
 *      backend interno — e a pasta de transbordo: consulta que passa do
 *      limite (ex.: count DISTINCT em anos de venda) grava em disco em vez de
 *      falhar. Sem ela o DuckDB tenta `.tmp` na pasta da app, que o container
 *      não deixa criar ("Failed to create directory .tmp" → 500);
 *   2. sem instalar/carregar extensões sozinho (nada de rede em runtime);
 *   3. `allowed_directories` = só o mart, ANTES de desligar o acesso externo;
 *   4. `enable_external_access = false` — fora do mart, nenhum arquivo é lido
 *      (testado: `read_csv` do `.env` e `read_parquet` fora do mart são
 *      recusados com "Permission Error");
 *   5. as views de cada dataset;
 *   6. `lock_configuration = true` — nenhuma consulta consegue desfazer 1–4.
 *
 * Cada dataset vira um SCHEMA e cada Parquet uma VIEW (`gapp.fato_ativo`).
 * A view lê o arquivo no momento da consulta: quando o ETL publica um mart novo
 * (tmp + rename atômico), a próxima consulta já enxerga, sem reiniciar.
 * Só uma TABELA nova no mart precisa de restart para ganhar view.
 *
 * @module modules/bipp/infrastructure/duckdb-mart.client
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DuckDBInstance } = require('@duckdb/node-api');

const MART_DIR = path.resolve(process.env.BIPP_MART_DIR || '/data/mart');
const MEMORY_LIMIT = process.env.BIPP_DUCKDB_MEMORY_LIMIT || '1GB';
const THREADS = process.env.BIPP_DUCKDB_THREADS || '2';
/** Transbordo em disco: fora do mart (que é só leitura) e com teto. */
const TEMP_DIR = path.resolve(process.env.BIPP_DUCKDB_TEMP_DIR || path.join(os.tmpdir(), 'bipp-duckdb'));
const MAX_TEMP = process.env.BIPP_DUCKDB_MAX_TEMP || '4GB';

/** Nome de schema/tabela: só o que o ETL gera (minúsculas, números, `_`). */
const IDENTIFIER = /^[a-z][a-z0-9_]*$/;

let instancePromise = null;

/** Caminho no formato que o DuckDB aceita em qualquer SO, com aspas escapadas. */
function sqlPath(p) {
    return p.replace(/\\/g, '/').replace(/'/g, "''");
}

function assertConfig() {
    if (!/^\d+(MB|GB)$/i.test(MEMORY_LIMIT)) {
        throw new Error(`BIPP_DUCKDB_MEMORY_LIMIT inválido: "${MEMORY_LIMIT}" (ex.: 1GB, 512MB)`);
    }
    if (!/^\d+(MB|GB)$/i.test(MAX_TEMP)) {
        throw new Error(`BIPP_DUCKDB_MAX_TEMP inválido: "${MAX_TEMP}" (ex.: 4GB)`);
    }
    if (!/^\d+$/.test(THREADS) || Number(THREADS) < 1) {
        throw new Error(`BIPP_DUCKDB_THREADS inválido: "${THREADS}"`);
    }
}

/** Datasets publicados: pastas do mart que já têm manifesto. */
function listDatasets() {
    if (!fs.existsSync(MART_DIR)) return [];
    return fs.readdirSync(MART_DIR, { withFileTypes: true })
        .filter(d => d.isDirectory() && IDENTIFIER.test(d.name))
        .filter(d => fs.existsSync(path.join(MART_DIR, d.name, '_manifest', `${d.name}.json`)))
        .map(d => d.name);
}

async function createInstance() {
    assertConfig();
    const instance = await DuckDBInstance.create(':memory:');
    const con = await instance.connect();
    try {
        await con.run(`SET memory_limit = '${MEMORY_LIMIT}'`);
        await con.run(`SET threads = ${Number(THREADS)}`);
        fs.mkdirSync(TEMP_DIR, { recursive: true });
        await con.run(`SET temp_directory = '${sqlPath(TEMP_DIR)}'`);
        await con.run(`SET max_temp_directory_size = '${MAX_TEMP}'`);
        await con.run('SET autoinstall_known_extensions = false');
        await con.run('SET autoload_known_extensions = false');
        await con.run(`SET allowed_directories = ['${sqlPath(MART_DIR)}']`);
        await con.run('SET enable_external_access = false');

        for (const dataset of listDatasets()) {
            await con.run(`CREATE SCHEMA ${dataset}`);
            const files = fs.readdirSync(path.join(MART_DIR, dataset))
                .filter(f => f.endsWith('.parquet') && IDENTIFIER.test(path.basename(f, '.parquet')));
            for (const file of files) {
                const table = path.basename(file, '.parquet');
                const full = sqlPath(path.join(MART_DIR, dataset, file));
                await con.run(`CREATE VIEW ${dataset}.${table} AS SELECT * FROM read_parquet('${full}')`);
            }
            console.log(`[bipp] dataset ${dataset}: ${files.length} tabelas`);
        }

        await con.run('SET lock_configuration = true');
    } finally {
        con.closeSync();
    }
    return instance;
}

/** Instância única do processo, criada na primeira chamada. */
function getInstance() {
    if (!instancePromise) {
        instancePromise = createInstance().catch(err => {
            instancePromise = null; // permite nova tentativa na próxima chamada
            throw err;
        });
    }
    return instancePromise;
}

/** BIGINT do DuckDB chega como `bigint`, que o JSON.stringify não aceita. */
function toPlain(row) {
    for (const key of Object.keys(row)) {
        if (typeof row[key] === 'bigint') row[key] = Number(row[key]);
    }
    return row;
}

/**
 * Executa uma consulta de leitura e devolve as linhas como objetos.
 *
 * Uma conexão por consulta: no DuckDB ela é barata, e consultas concorrentes
 * não disputam a mesma conexão. Valores do usuário SEMPRE por `params`
 * (`$1`, `$2`...), nunca concatenados no SQL.
 *
 * @param {string} sql
 * @param {Array|Object} [params]
 * @returns {Promise<Object[]>}
 */
async function query(sql, params) {
    const instance = await getInstance();
    const con = await instance.connect();
    try {
        const reader = await con.runAndReadAll(sql, params);
        return reader.getRowObjectsJS().map(toPlain);
    } finally {
        con.closeSync();
    }
}

/**
 * Manifesto do dataset no mart (`_manifest/<dataset>.json`), escrito pelo ETL
 * ao fim de cada carga. `generated_at` é a versão do dado.
 *
 * @param {string} dataset
 * @returns {Promise<Object|null>} null se o dataset ainda não foi publicado
 */
async function readManifest(dataset) {
    if (!IDENTIFIER.test(dataset)) return null;
    const file = path.join(MART_DIR, dataset, '_manifest', `${dataset}.json`);
    try {
        return JSON.parse(await fs.promises.readFile(file, 'utf8'));
    } catch (err) {
        if (err.code === 'ENOENT') return null;
        throw err;
    }
}

module.exports = { getInstance, query, readManifest, listDatasets, MART_DIR };
