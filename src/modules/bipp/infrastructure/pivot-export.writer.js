'use strict';

/**
 * @fileoverview Escrita EM FLUXO da exportação do pivô (D19): CSV direto na
 * resposta, com contrapressão (`drain`), e XLSX com
 * `ExcelJS.stream.xlsx.WorkbookWriter` (o `exceljs` já é dependência da API).
 *
 * - Formatos iguais aos de `shared/table/exportXlsx.ts` do front: R$ com
 *   negativo em vermelho, inteiro `#,##0`, decimal `#,##0.00#`; cabeçalho em
 *   negrito, congelado e com filtro.
 * - Texto vai como TEXTO (o exceljs só grava fórmula quando recebe
 *   `{ formula }`): um rótulo "=..." do Consinco não vira fórmula no `.xlsx`.
 * - A cada `YIELD_EVERY` (200) linhas o laço devolve a vez ao event loop: o
 *   `api-bipp` é um processo só e continua atendendo as telas (achado P4 do
 *   `09-performance.md`: de 1000 em 1000 o laço segurava ~230 ms).
 * - Cliente desistiu (sinal da requisição abortado) → para de escrever e lança;
 *   quem chamou destrói a resposta.
 *
 * @module modules/bipp/infrastructure/pivot-export.writer
 */

const { once } = require('node:events');
const ExcelJS = require('exceljs');
const { csvLine, csvText } = require('../application/acpp/acpp-pivot-export');

const MONEY_FORMAT = '"R$" #,##0.00;[Red]-"R$" #,##0.00';
const INTEGER_FORMAT = '#,##0';
const DECIMAL_FORMAT = '#,##0.00#';

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const CSV_MIME = 'text/csv; charset=utf-8';

/** Linhas por bloco escrito no CSV. */
const CSV_CHUNK_ROWS = 500;
/** Linhas do XLSX entre duas pausas para o event loop. */
const YIELD_EVERY = 200;

function abortedError() {
    const error = new Error('exportação interrompida: o cliente fechou a conexão');
    error.code = 'BIPP_EXPORT_ABORTED';
    return error;
}

function assertNotAborted(signal) {
    if (signal?.aborted) throw abortedError();
}

/** Promessa que rejeita quando o sinal aborta (nunca resolve). */
function whenAborted(signal) {
    return new Promise((resolve, reject) => {
        if (!signal) return;
        if (signal.aborted) reject(abortedError());
        else signal.addEventListener('abort', () => reject(abortedError()), { once: true });
    });
}

const yieldToLoop = () => new Promise(resolve => setImmediate(resolve));

function numberFormat(column, value) {
    if (column.kind === 'money') return MONEY_FORMAT;
    return Number.isInteger(value) ? INTEGER_FORMAT : DECIMAL_FORMAT;
}

/**
 * CSV: `;`, vírgula decimal, BOM UTF-8, CRLF, sem linha de total.
 *
 * @param {import('stream').Writable} out
 * @param {{ columns: Object[], rows: Iterable<any[]>, signal?: AbortSignal|null }} table
 * @returns {Promise<number>} linhas escritas
 */
async function writeCsv(out, { columns, rows, signal = null }) {
    const write = async (chunk) => {
        assertNotAborted(signal);
        if (!out.write(chunk)) {
            // `once` com `signal` tira o listener ao terminar (sem acumular um por bloco).
            try {
                await once(out, 'drain', signal ? { signal } : undefined);
            } catch (error) {
                if (signal?.aborted) throw abortedError();
                throw error;
            }
        }
    };

    let buffer = `﻿${columns.map(c => csvText(c.header)).join(';')}\r\n`;
    let count = 0;
    for (const values of rows) {
        buffer += `${csvLine(columns, values)}\r\n`;
        count += 1;
        if (count % CSV_CHUNK_ROWS === 0) {
            await write(buffer);
            buffer = '';
        }
    }
    if (buffer) await write(buffer);
    assertNotAborted(signal);
    out.end();
    return count;
}

/**
 * XLSX: aba "Dados" (cabeçalho, linhas, total) e aba "Sobre" (o recorte).
 *
 * @param {import('stream').Writable} out
 * @param {{ columns: Object[], rows: Iterable<any[]>, widths: number[], totalRow: any[],
 *           about: Array<[string, any]>, signal?: AbortSignal|null }} table
 * @returns {Promise<number>} linhas escritas (sem cabeçalho e total)
 */
async function writeXlsx(out, { columns, rows, widths, totalRow, about, signal = null }) {
    const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({ stream: out, useStyles: true, useSharedStrings: false });
    const sheet = workbook.addWorksheet('Dados', { views: [{ state: 'frozen', ySplit: 1 }] });
    sheet.columns = columns.map((c, i) => ({ key: `c${i}`, width: widths[i] }));

    const header = sheet.addRow(columns.map(c => c.header));
    header.font = { bold: true };
    header.eachCell((cell) => {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF3F4F6' } };
        cell.border = { bottom: { style: 'thin', color: { argb: 'FFD1D5DB' } } };
    });
    header.commit();

    let count = 0;
    for (const values of rows) {
        const row = sheet.addRow(values);
        values.forEach((value, i) => {
            if (typeof value === 'number') row.getCell(i + 1).numFmt = numberFormat(columns[i], value);
        });
        row.commit();
        count += 1;
        if (count % YIELD_EVERY === 0) {
            await yieldToLoop();
            assertNotAborted(signal);
        }
    }
    if (count) sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: columns.length } };

    const total = sheet.addRow(totalRow);
    total.font = { bold: true };
    totalRow.forEach((value, i) => {
        if (typeof value === 'number') total.getCell(i + 1).numFmt = numberFormat(columns[i], value);
    });
    total.commit();
    sheet.commit();

    const info = workbook.addWorksheet('Sobre');
    info.columns = [{ key: 'campo', width: 24 }, { key: 'valor', width: 70 }];
    for (const [name, value] of about) {
        const line = info.addRow([name, value]);
        line.getCell(1).font = { bold: true };
        line.commit();
    }
    info.commit();

    assertNotAborted(signal);
    // O `commit` só resolve no `finish` da resposta: se o cliente sair antes, não ficar esperando para sempre.
    await (signal ? Promise.race([workbook.commit(), whenAborted(signal)]) : workbook.commit());
    return count;
}

module.exports = { writeCsv, writeXlsx, XLSX_MIME, CSV_MIME, MONEY_FORMAT, INTEGER_FORMAT, DECIMAL_FORMAT };
