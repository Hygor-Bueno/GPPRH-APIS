'use strict';

/**
 * Exportação do pivô do ACPP (D19): CSV com proteção contra fórmula e sem
 * linha de total; XLSX com linha de total igual ao rodapé e aba "Sobre"; e a
 * rota real (`routes.js`) atrás da chave `BIPP_ACPP_EXPORT_ENABLED`, com a
 * mesma autorização da tela. Sem DuckDB: a "consulta" devolve linhas prontas.
 */

const { PassThrough } = require('node:stream');
const express = require('express');
const request = require('supertest');
const ExcelJS = require('exceljs');

const { parseFilters } = require('../application/acpp/acpp-filters');
const { parsePivotOptions } = require('../application/acpp/acpp-pivot');
const { buildExportTable, csvText, csvNumber } = require('../application/acpp/acpp-pivot-export');
const { writeCsv, writeXlsx } = require('../infrastructure/pivot-export.writer');
const { AcppUseCases } = require('../application/acpp/acpp.use-cases');
const { createSheetCache } = require('../infrastructure/sheet-cache');
const { createExportSlots } = require('../infrastructure/export-slots');
const { parsePivotConfig } = require('../infrastructure/pivot-config');

const MEASURES = ['qty', 'sales', 'net_cost', 'taxes', 'profit', 'promo_sales', 'expense'];

/** Linhas como as de `levelSelect` (1 nível), com rótulos perigosos para planilha. */
function mockLevelRows() {
    const labels = ['=HYPERLINK("http://x","clique")', '-5 PROMO', '+SOMA', '@cmd', '\tTAB', 'VINHO "RESERVA"',
        'Água mineral', null, 'SUCO; UVA', 'ARROZ 5KG'];
    const detail = labels.map((label, i) => {
        const sales = (i + 1) * 10.25;
        return {
            k0: String(i + 1), l0: label, qty: i + 0.5, sales, net_cost: sales / 2, taxes: 1, profit: sales / 4,
            promo_sales: 0, expense: 0, is_total: 0,
        };
    });
    const total = { k0: null, l0: null, is_total: 1 };
    for (const m of MEASURES) total[m] = detail.reduce((s, r) => s + r[m], 0);
    return [total, ...detail];
}

function makeUseCases() {
    return new AcppUseCases({
        query: jest.fn(async () => mockLevelRows()),
        readManifest: async () => ({ generated_at: '2026-12-17T16:59:31.336142+00:00', data_ate: '2026-12-15' }),
        pivotCache: createSheetCache({ maxWeight: 1000, weigh: l => l.rows.length + 1 }),
    });
}

/** Saída em memória com contrapressão real (highWaterMark pequeno). */
function sink() {
    const out = new PassThrough({ highWaterMark: 64 });
    const chunks = [];
    out.on('data', c => chunks.push(c));
    const done = new Promise(resolve => out.on('end', resolve));
    return { out, done, buffer: () => Buffer.concat(chunks) };
}

async function exportTable(query) {
    const uc = makeUseCases();
    const found = await uc.getPivotView(parseFilters(query), query.dims, parsePivotOptions(query));
    return { found, table: buildExportTable(found, { query, totalLabel: query.total_label, now: new Date(2026, 11, 18, 10, 5) }) };
}

describe('CSV — célula', () => {
    test.each([
        ['=1+1', '"\'=1+1"'],
        ['-5 PROMO', '"\'-5 PROMO"'],
        ['+SOMA', '"\'+SOMA"'],
        ['@cmd', '"\'@cmd"'],
        ['\tTAB', '"\'\tTAB"'],
        ['\rCR', '"\'\rCR"'],
        ['VINHO "RESERVA"', '"VINHO ""RESERVA"""'],
        ['ARROZ', '"ARROZ"'],
    ])('texto %j → %s', (value, expected) => {
        expect(csvText(value)).toBe(expected);
    });

    test('número: vírgula decimal, negativo sem aspas, nulo vazio', () => {
        expect(csvNumber(10.25)).toBe('10,25');
        expect(csvNumber(-3)).toBe('-3');
        expect(csvNumber(null)).toBe('""');
    });
});

describe('CSV — arquivo', () => {
    test('BOM, ;, CRLF, todas as linhas na ordem da tela, sem linha de total, fórmula neutralizada', async () => {
        const { found, table } = await exportTable({ dims: 'product', format: 'csv', sort: 'key' });
        const { out, done, buffer } = sink();
        const written = await writeCsv(out, { columns: table.columns, rows: table.rows() });
        await done;
        const text = buffer().toString('utf8');

        expect(text.startsWith('﻿')).toBe(true);
        const lines = text.slice(1).split('\r\n');
        expect(lines.pop()).toBe(''); // termina com CRLF
        expect(written).toBe(found.view.count);
        expect(lines).toHaveLength(1 + found.view.count); // cabeçalho + linhas, SEM total
        expect(lines[0]).toBe('"Produto";"Venda";"% do nível";"Lucratividade";"Margem";"Quantidade";"Custo líquido";"Impostos";"Venda em promoção"');
        expect(lines[1].startsWith('"\'=HYPERLINK(""http://x"",""clique"")";10,25;')).toBe(true);
        expect(lines[2].startsWith('"\'-5 PROMO";20,5;')).toBe(true);
        expect(lines.some(l => l.startsWith('"Não informado";'))).toBe(true);
        expect(lines.some(l => /^"Total/.test(l))).toBe(false);
        // soma da coluna Venda = total da API (as 8 últimas células são as medidas; o rótulo pode ter ";")
        const sales = lines.slice(1).reduce((s, l) => s + Number(l.split(';').slice(-8)[0].replace(',', '.')), 0);
        expect(lines.some(l => l.startsWith('"SUCO; UVA";'))).toBe(true);
        expect(sales).toBeCloseTo(found.level.total.sales, 6);
    });

    test('com q: só as linhas que casam, na ordem pedida', async () => {
        const { table } = await exportTable({ dims: 'product', format: 'csv', q: 'agua' });
        const { out, done, buffer } = sink();
        await writeCsv(out, { columns: table.columns, rows: table.rows() });
        await done;
        const lines = buffer().toString('utf8').slice(1).trim().split('\r\n');
        expect(lines).toHaveLength(2);
        expect(lines[1].startsWith('"Água mineral";')).toBe(true);
    });
});

describe('XLSX — arquivo', () => {
    async function readBack(query) {
        const { found, table } = await exportTable(query);
        const { out, done, buffer } = sink();
        await writeXlsx(out, {
            columns: table.columns, rows: table.rows(), widths: table.widths(), totalRow: table.totalRow, about: table.about,
        });
        await done;
        const workbook = new ExcelJS.Workbook();
        await workbook.xlsx.load(buffer());
        return { found, workbook };
    }

    test('linhas + linha de total = rodapé (total do nível), aba "Sobre", texto nunca vira fórmula', async () => {
        const { found, workbook } = await readBack({ dims: 'product', format: 'xlsx' });
        const sheet = workbook.getWorksheet('Dados');
        expect(sheet.rowCount).toBe(1 + found.view.count + 1);
        expect(sheet.getRow(1).getCell(1).value).toBe('Produto');

        const totalRow = sheet.getRow(sheet.rowCount);
        expect(totalRow.getCell(1).value).toBe('Total');
        expect(totalRow.getCell(2).value).toBeCloseTo(found.level.total.sales, 6); // Venda
        expect(totalRow.getCell(3).value).toBe(100); // % do nível
        expect(totalRow.getCell(4).value).toBeCloseTo(found.level.total.profit, 6);
        expect(totalRow.getCell(5).value).toBe(found.level.total.margin_pct);
        expect(totalRow.getCell(2).numFmt).toBe('"R$" #,##0.00;[Red]-"R$" #,##0.00');

        let sales = 0;
        for (let r = 2; r < sheet.rowCount; r += 1) sales += sheet.getRow(r).getCell(2).value;
        expect(sales).toBeCloseTo(found.level.total.sales, 6);

        let formulaCell = null;
        sheet.eachRow((row) => { if (String(row.getCell(1).value).startsWith('=HYPERLINK')) formulaCell = row.getCell(1); });
        expect(formulaCell.type).toBe(ExcelJS.ValueType.String);
        expect(formulaCell.value).toBe('=HYPERLINK("http://x","clique")');

        const about = workbook.getWorksheet('Sobre');
        const info = {};
        about.eachRow(row => { info[row.getCell(1).value] = row.getCell(2).value; });
        expect(info['Versão da carga']).toBe('2026-12-17T16:59:31.336142+00:00');
        expect(info['Dados até']).toBe('2026-12-15');
        expect(info['Níveis']).toBe('Produto');
        expect(info.Linhas).toBe(found.view.count);
        expect(info['Ordenação']).toBe('Venda (decrescente)');
    });

    test('com q: linha "Total filtrado" = filtered.total; % do nível = filtrado ÷ nível; rótulo do usuário é texto', async () => {
        const { found, workbook } = await readBack({ dims: 'product', format: 'xlsx', q: 'vinho', total_label: '=Total de VINHO' });
        const sheet = workbook.getWorksheet('Dados');
        expect(sheet.rowCount).toBe(1 + 1 + 1);
        const totalRow = sheet.getRow(sheet.rowCount);
        expect(totalRow.getCell(1).type).toBe(ExcelJS.ValueType.String);
        expect(totalRow.getCell(1).value).toBe('=Total de VINHO');
        expect(totalRow.getCell(2).value).toBeCloseTo(found.view.filtered.total.sales, 6);
        expect(totalRow.getCell(3).value).toBe(Number(((found.view.filtered.total.sales / found.level.total.sales) * 100).toFixed(2)));

        const about = {};
        workbook.getWorksheet('Sobre').eachRow(row => { about[row.getCell(1).value] = row.getCell(2).value; });
        expect(about['Filtro de rótulo']).toBe('vinho');
    });

    test('sem total_label e com q: "Total filtrado"', async () => {
        const { table } = await exportTable({ dims: 'product', format: 'xlsx', q: 'vinho' });
        expect(table.totalRow[0]).toBe('Total filtrado');
        expect(table.fileName('xlsx')).toBe('BIPP_ACPP_product_2026-12-18.xlsx');
    });
});

describe('vagas da exportação', () => {
    test('uma por vez, fila de 2; cheia → 503 BIPP_BUSY; desistir na fila sai dela', async () => {
        const slots = createExportSlots({ maxConcurrent: 1, queueMax: 2 });
        const release1 = await slots.acquire();
        const controller = new AbortController();
        const second = slots.acquire(controller.signal);
        const third = slots.acquire();
        await expect(slots.acquire()).rejects.toMatchObject({ statusCode: 503, code: 'BIPP_BUSY' });

        controller.abort();
        await expect(second).rejects.toMatchObject({ statusCode: 499, code: 'BIPP_CANCELLED' });
        expect(slots.stats()).toEqual({ active: 1, queued: 1 });

        release1();
        release1(); // devolver duas vezes não libera duas vagas
        const release3 = await third;
        expect(slots.stats()).toEqual({ active: 1, queued: 0 });
        release3();
        expect(slots.stats()).toEqual({ active: 0, queued: 0 });
    });
});

describe('configuração (validada na subida)', () => {
    test('padrões (P3): teto 50 mil, cache 200 mil, 1 exportação, exportação DESLIGADA', () => {
        expect(parsePivotConfig({})).toEqual({
            maxRows: 50000, cacheRows: 200000, exportMaxConcurrent: 1, exportQueueMax: 2, exportEnabled: false,
        });
    });

    test('ligar a exportação só com true/1', () => {
        expect(parsePivotConfig({ BIPP_ACPP_EXPORT_ENABLED: 'true' }).exportEnabled).toBe(true);
        expect(parsePivotConfig({ BIPP_ACPP_EXPORT_ENABLED: '0' }).exportEnabled).toBe(false);
    });

    test.each([
        [{ BIPP_PIVOT_MAX_ROWS: '0' }, 'BIPP_PIVOT_MAX_ROWS'],
        [{ BIPP_PIVOT_MAX_ROWS: '100mil' }, 'BIPP_PIVOT_MAX_ROWS'],
        [{ BIPP_PIVOT_CACHE_ROWS: '-1' }, 'BIPP_PIVOT_CACHE_ROWS'],
        [{ BIPP_PIVOT_MAX_ROWS: '200000', BIPP_PIVOT_CACHE_ROWS: '200000' }, 'BIPP_PIVOT_CACHE_ROWS'],
        [{ BIPP_EXPORT_MAX_CONCURRENT: '0' }, 'BIPP_EXPORT_MAX_CONCURRENT'],
        [{ BIPP_ACPP_EXPORT_ENABLED: 'talvez' }, 'BIPP_ACPP_EXPORT_ENABLED'],
    ])('%j → não sobe', (env, name) => {
        expect(() => parsePivotConfig(env)).toThrow(name);
    });
});

// ─── Rota real (routes.js), com sessão, catálogo e DuckDB simulados ──────────

const mockState = {
    config: { exportEnabled: false },
    user: { id: 42, permissions: ['BIPP_USE'] },
    app: { code: 'acpp', status: 'active', space: null },
    useCases: null,
};

jest.mock('../../../middlewares/auth.middleware', () => (req, res, next) => {
    req.user = mockState.user;
    next();
});

jest.mock('../infrastructure/duckdb-mart.client', () => ({
    getInstance: async () => ({}), listDatasets: () => [], readManifest: async () => null, queryStats: () => null,
    query: async () => [], MART_DIR: '/data/mart',
}));

// Deixa um teste forçar erro na montagem da tabela (A5); sem isso, a real.
jest.mock('../application/acpp/acpp-pivot-export', () => {
    const actual = jest.requireActual('../application/acpp/acpp-pivot-export');
    return {
        ...actual,
        buildExportTable: (...args) => (mockState.buildExportTable || actual.buildExportTable)(...args),
    };
});

jest.mock('../infrastructure/bipp-services', () => {
    const slots = jest.requireActual('../infrastructure/export-slots').createExportSlots({ maxConcurrent: 1, queueMax: 2 });
    return {
        catalog: { findApp: async () => mockState.app },
        // routes.js e o controller desestruturam no require: objetos fixos que delegam.
        pivotConfig: mockState.config,
        acppUseCases: {
            getPivot: (...args) => mockState.useCases.getPivot(...args),
            getPivotView: (...args) => mockState.useCases.getPivotView(...args),
            getFilters: (...args) => mockState.useCases.getFilters(...args),
        },
        exportSlots: slots,
        gappUseCases: {}, catalogUseCases: {}, loadsUseCases: {}, sheetCache: {},
    };
});

describe('rota GET /bipp/acpp/pivot/export', () => {
    const { errorHandler } = require('../../../middlewares/error.middleware');
    const routes = require('../routes');
    const app = express();
    app.use('/bipp', routes);
    app.use((req, res, next) => { // o mesmo 404 do app.factory
        const err = new Error(`Rota ${req.originalUrl} não encontrada.`);
        err.statusCode = 404;
        next(err);
    });
    app.use(errorHandler);

    beforeEach(() => {
        mockState.useCases = makeUseCases();
        mockState.buildExportTable = null;
        mockState.user = { id: 42, permissions: ['BIPP_USE'] };
        jest.spyOn(console, 'log').mockImplementation(() => {});
        jest.spyOn(console, 'error').mockImplementation(() => {});
    });
    afterEach(() => {
        console.log.mockRestore();
        console.error.mockRestore();
    });

    test('chave desligada (padrão): 404 de rota inexistente, sem consulta', async () => {
        mockState.config.exportEnabled = false;
        const res = await request(app).get('/bipp/acpp/pivot/export?dims=product&format=csv');
        expect(res.status).toBe(404);
        expect(res.body).toEqual({ error: true, message: 'Rota /bipp/acpp/pivot/export?dims=product&format=csv não encontrada.' });
        expect(mockState.useCases.query).not.toHaveBeenCalled();
    });

    test('ligada: CSV em anexo, no-store, nome só com o id do nível, e UMA linha de log sem valores', async () => {
        mockState.config.exportEnabled = true;
        const res = await request(app).get('/bipp/acpp/pivot/export?dims=product&format=csv&sort=key')
            .buffer(true).parse((r, cb) => { const c = []; r.on('data', d => c.push(d)); r.on('end', () => cb(null, Buffer.concat(c))); });
        expect(res.status).toBe(200);
        expect(res.headers['content-type']).toMatch(/^text\/csv/);
        expect(res.headers['cache-control']).toBe('no-store');
        expect(res.headers['content-disposition']).toMatch(/^attachment; filename="BIPP_ACPP_product_\d{4}-\d{2}-\d{2}\.csv"$/);
        expect(res.body.toString('utf8').split('\r\n')).toHaveLength(1 + 10 + 1);

        const logs = console.log.mock.calls.map(c => c.join(' ')).filter(l => l.includes('[bipp] exportação'));
        expect(logs).toHaveLength(1);
        const entry = JSON.parse(logs[0].replace('[bipp] exportação ', ''));
        expect(entry).toMatchObject({ app: 'acpp', user: 42, format: 'csv', rows: 10, status: 'ok' });
        expect(logs[0]).not.toMatch(/VINHO|HYPERLINK|10,25/);
    });

    test('ligada: XLSX em anexo', async () => {
        mockState.config.exportEnabled = true;
        const res = await request(app).get('/bipp/acpp/pivot/export?dims=product&format=xlsx')
            .buffer(true).parse((r, cb) => { const c = []; r.on('data', d => c.push(d)); r.on('end', () => cb(null, Buffer.concat(c))); });
        expect(res.status).toBe(200);
        expect(res.headers['content-type']).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        const workbook = new ExcelJS.Workbook();
        await workbook.xlsx.load(res.body);
        expect(workbook.getWorksheet('Dados').rowCount).toBe(12);
        expect(workbook.getWorksheet('Sobre')).toBeDefined();
    });

    test('ligada: mesma autorização da tela (sem espaço → 403) e validação (format ausente → 400)', async () => {
        mockState.config.exportEnabled = true;
        mockState.user = { id: 1, permissions: [] };
        expect((await request(app).get('/bipp/acpp/pivot/export?dims=product&format=csv')).status).toBe(403);
        mockState.user = { id: 1, permissions: ['BIPP_USE'] };
        expect((await request(app).get('/bipp/acpp/pivot/export?dims=product')).status).toBe(400);
        expect((await request(app).get('/bipp/acpp/pivot/export?dims=product&format=csv&sort=drop')).status).toBe(400);
    });

    test('ligada: versão antiga fora do cache → 409, como na tela', async () => {
        mockState.config.exportEnabled = true;
        const res = await request(app).get('/bipp/acpp/pivot/export?dims=product&format=csv&version=2026-12-01T00:00:00Z');
        expect(res.status).toBe(409);
        expect(res.body).toMatchObject({ error: true, code: 'BIPP_VERSION_CHANGED' });
    });

    test('A5: erro ao montar a tabela não prende a vaga (a próxima exportação sai)', async () => {
        mockState.config.exportEnabled = true;
        const { exportSlots } = require('../infrastructure/bipp-services');
        mockState.buildExportTable = () => { throw new Error('falha inesperada na montagem'); };
        const failed = await request(app).get('/bipp/acpp/pivot/export?dims=product&format=csv');
        expect(failed.status).toBe(500);
        expect(JSON.stringify(failed.body)).not.toMatch(/montagem|stack/);
        expect(exportSlots.stats()).toEqual({ active: 0, queued: 0 });
        mockState.buildExportTable = null;
        const ok = await request(app).get('/bipp/acpp/pivot/export?dims=product&format=csv');
        expect(ok.status).toBe(200);
        expect(exportSlots.stats()).toEqual({ active: 0, queued: 0 });
    });

    test('F8: /acpp/filters devolve export_enabled (boolean) conforme a chave', async () => {
        mockState.useCases.getFilters = jest.fn(async () => ({ version: 'v1', stores: [] }));
        mockState.config.exportEnabled = false;
        const off = await request(app).get('/bipp/acpp/filters');
        expect(off.status).toBe(200);
        expect(off.body.data).toEqual({ version: 'v1', stores: [], export_enabled: false });
        mockState.config.exportEnabled = true;
        const on = await request(app).get('/bipp/acpp/filters');
        expect(on.body.data.export_enabled).toBe(true);
        // não altera o objeto guardado no cache
        const cached = { version: 'v1' };
        mockState.useCases.getFilters = jest.fn(async () => cached);
        await request(app).get('/bipp/acpp/filters');
        expect(cached).not.toHaveProperty('export_enabled');
        // mart sem carga: o campo vem também
        mockState.useCases.getFilters = jest.fn(async () => ({ version: null }));
        expect((await request(app).get('/bipp/acpp/filters')).body.data).toEqual({ version: null, export_enabled: true });
    });

    test('pivô paginado pela rota: contrato da resposta', async () => {
        const res = await request(app).get('/bipp/acpp/pivot?dims=product&page=1&page_size=4&sort=label&q=a');
        expect(res.status).toBe(200);
        expect(Object.keys(res.body.data)).toEqual(['version', 'levels', 'available', 'sort', 'q', 'page', 'page_size',
            'pages', 'has_more', 'level_rows', 'row_count', 'total', 'filtered', 'max_sales', 'rows']);
        expect(res.body.data.rows).toHaveLength(4);
    });
});
