const ExcelJS = require('exceljs');
const { XlsxOccurrenceSheetReader } = require('../xlsx-occurrence-sheet.reader');

/** Planilha antiga: "Caso" no lugar de Título, sem Natureza; outras abas são relatório. */
async function oldWorkbook() {
    const book = new ExcelJS.Workbook();
    const hidden = book.addWorksheet('Config');
    hidden.state = 'hidden';
    const main = book.addWorksheet('Ocorrências');
    main.addRow(['Controle de ocorrências']);
    main.addRow(['Loja', 'Caso', 'Data', 'Descrição', 'Ações']);
    main.addRow(['Interlagos', 'Cliente escorregou', new Date(Date.UTC(2024, 0, 5)), 'Piso molhado', 'Sinalizado']);
    main.addRow([]);
    const report = book.addWorksheet('Relatório mensal');
    report.addRow(['Mês', 'Total']);
    report.addRow(['Jan', 3]);
    return { buffer: await book.xlsx.writeBuffer(), originalname: 'antiga.xlsx' };
}

describe('leitor das planilhas de ocorrências', () => {
    it('por padrão lê só a primeira aba visível e lista as outras como não lidas', async () => {
        const book = await new XlsxOccurrenceSheetReader().read(await oldWorkbook());
        expect(book.sheets.map((s) => s.name)).toEqual(['Ocorrências']);
        expect(book.skipped).toEqual(['Relatório mensal']);
        expect(book.sheets[0].error).toBeNull();
        expect(book.sheets[0].rows).toEqual([{
            row_no: 3, raw_date: '2024-01-05', raw_store: 'Interlagos', raw_nature: null,
            raw_title: 'Cliente escorregou', raw_description: 'Piso molhado', raw_actions: 'Sinalizado',
        }]);
    });

    it('com allSheets lê todas as visíveis (aba sem cabeçalho volta com erro)', async () => {
        const book = await new XlsxOccurrenceSheetReader().read(await oldWorkbook(), { allSheets: true });
        expect(book.sheets.map((s) => [s.name, s.rows.length, Boolean(s.error)])).toEqual([['Ocorrências', 1, false], ['Relatório mensal', 0, true]]);
        expect(book.skipped).toEqual([]);
    });
});
