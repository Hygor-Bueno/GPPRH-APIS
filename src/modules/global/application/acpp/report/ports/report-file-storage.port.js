'use strict';

/**
 * @fileoverview Porta dos arquivos de uma análise do ACPP (planilha e PDF).
 * Implementação: `infrastructure/acpp/report/acpp-report-file.storage`, sobre
 * o `FileService` (registro em `_files`, módulo `ACPP`).
 *
 * A fila guarda só o `_files.id` de cada arquivo (`acpp_reports.xlsx_file_id`
 * e `pdf_file_id`); onde ele está no disco é problema do `FileService`.
 *
 * Sem `remove` de propósito: o `FileService` deduplica pelo hash, e a mesma
 * linha de `_files` pode estar referenciada em outro lugar. Por isso o worker
 * só grava depois da última conferência de cancelamento.
 *
 * @module modules/global/application/acpp/report/ports/report-file-storage.port
 */

/* eslint-disable no-unused-vars */
class ReportFileStoragePort {
    /**
     * Valida e grava o arquivo gerado.
     * @param {{ buffer: Buffer, fileName: string, mimeType: string }} file
     * @param {number} userId - quem pediu a análise
     * @returns {Promise<{ fileId: number }>}
     */
    async save(file, userId) { throw new Error('not implemented'); }

    /**
     * Caminho absoluto do arquivo, ou `null` se o registro não está ativo ou o
     * arquivo não está no disco.
     * @param {number} fileId
     * @returns {Promise<string|null>}
     */
    async resolve(fileId) { throw new Error('not implemented'); }
}

module.exports = { ReportFileStoragePort };
