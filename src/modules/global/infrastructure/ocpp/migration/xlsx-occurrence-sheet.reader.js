/**
 * @fileoverview Lê as planilhas de ocorrências (.xlsx) em memória com ExcelJS.
 * O arquivo NÃO é gravado em lugar nenhum: só as linhas seguem para a tabela
 * intermediária, junto com o SHA-256 do arquivo (chave contra reimportação).
 *
 * Por padrão lê SÓ a primeira aba visível: nas planilhas as outras costumam
 * ser relatório mensal ou análise. `allSheets` lê todas as visíveis.
 *
 * Cada aba: o cabeçalho é a primeira linha (entre as 10 primeiras) que tem
 * Data, Loja e Título/Caso (nomes aceitos em `HEADER_FIELDS`); linha
 * totalmente vazia é pulada.
 *
 * @module modules/global/infrastructure/ocpp/migration/xlsx-occurrence-sheet.reader
 */

const crypto = require('crypto');
const ExcelJS = require('exceljs');
const { mapHeader, parseSheetDate } = require('../../../domain/ocpp/migration/occurrence-migration.rules');

const HEADER_SCAN_ROWS = 10;
const FIELDS = ['raw_date', 'raw_store', 'raw_nature', 'raw_title', 'raw_description', 'raw_actions'];
const LIMITS = { raw_date: 50, raw_store: 255, raw_nature: 255, raw_title: 500 };

/** Valor da célula ExcelJS → `Date` (só data) ou texto. Fórmula usa o resultado. */
function cellValue(value) {
    if (value === null || value === undefined) return null;
    if (value instanceof Date) return value;
    if (typeof value !== 'object') return value;
    if (value.richText) return value.richText.map((part) => part.text).join('');
    if ('result' in value) return cellValue(value.result);
    if ('text' in value) return cellValue(value.text);
    return null;
}

function toText(value, field) {
    if (value === null || value === undefined) return null;
    if (field === 'raw_date') return parseSheetDate(value) ?? String(value).trim().slice(0, LIMITS.raw_date);
    const text = String(value).replace(/\r\n/g, '\n').trim();
    if (!text) return null;
    return LIMITS[field] ? text.slice(0, LIMITS[field]) : text;
}

function rowValues(row) {
    const values = [];
    row.eachCell({ includeEmpty: true }, (cell, col) => { values[col - 1] = cellValue(cell.value); });
    return values;
}

function findHeader(sheet) {
    for (let r = 1; r <= Math.min(HEADER_SCAN_ROWS, sheet.rowCount); r++) {
        const header = mapHeader(rowValues(sheet.getRow(r)));
        if (header.missing.length === 0) return { row: r, columns: header.columns };
    }
    return null;
}

function readSheet(sheet) {
    const header = findHeader(sheet);
    if (!header) return { name: sheet.name, rows: [], error: 'Cabeçalho não encontrado (Data, Loja e Título ou Caso).' };
    const rows = [];
    for (let r = header.row + 1; r <= sheet.rowCount; r++) {
        const values = rowValues(sheet.getRow(r));
        const raw = Object.fromEntries(FIELDS.map((f) => [f, toText(values[header.columns[f]], f)]));
        if (FIELDS.some((f) => raw[f] !== null)) rows.push({ row_no: r, ...raw });
    }
    return { name: sheet.name, rows, error: null };
}

class XlsxOccurrenceSheetReader {
    /**
     * @param {{ buffer: Buffer, originalname: string }} file - item de `req.files` (memória)
     * @param {{ allSheets?: boolean }} [options] - padrão: só a primeira aba visível
     * @returns {Promise<{ hash: string, name: string, sheets: Array<{name, rows, error}>, skipped: string[] }>}
     *          `skipped` = abas visíveis não lidas
     * @throws {Error} arquivo que não é .xlsx válido
     */
    async read(file, { allSheets = false } = {}) {
        const workbook = new ExcelJS.Workbook();
        await workbook.xlsx.load(file.buffer);
        const visible = workbook.worksheets.filter((sheet) => !sheet.state || sheet.state === 'visible');
        const chosen = allSheets ? visible : visible.slice(0, 1);
        return {
            hash: crypto.createHash('sha256').update(file.buffer).digest('hex'),
            name: file.originalname,
            sheets: chosen.map(readSheet),
            skipped: visible.slice(chosen.length).map((sheet) => sheet.name),
        };
    }
}

module.exports = { XlsxOccurrenceSheetReader };
