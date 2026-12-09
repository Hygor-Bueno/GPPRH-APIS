'use strict';

/**
 * @fileoverview Arquivos das análises do ACPP no `_files` — implementa
 * `ReportFileStoragePort`.
 *
 * Planilha e PDF passam pelo `FileService` como o resto do monolito (magic
 * bytes, varredura de PDF, zip bomb, deduplicação por hash) e ficam em
 * `storage/uploads/ACPP/AAAA/MM/DD/<hash>.<ext>`. O módulo `ACPP` é restrito
 * na rota genérica `/files/:fileId` (`files.controller`): margem é do
 * comercial, e só sai por `GET /acpp/reports/:id/{xlsx,pdf}`, com `ACPP_USE`.
 *
 * Até 2026-12-09 o worker gravava direto em `storage/acpp/reports`, fora do
 * `_files` — foi assim que a análise #1, gerada pelo container de teste, ficou
 * registrada no banco de produção com o arquivo em outra pasta.
 *
 * @module modules/global/infrastructure/acpp/report/acpp-report-file.storage
 */

const fs = require('fs');

const { ReportFileStoragePort } = require('../../../application/acpp/report/ports/report-file-storage.port');
const { FileService } = require('../../../../../utils/file/file.service');

/** Nome do módulo em `_files` — também o diretório em `storage/uploads/`. */
const STORAGE_MODULE = 'ACPP';

class AcppReportFileStorage extends ReportFileStoragePort {
    async save({ buffer, fileName, mimeType }, userId) {
        const record = await FileService.save(
            { buffer, originalname: fileName, mimetype: mimeType, size: buffer.length },
            STORAGE_MODULE,
            userId,
        );
        return { fileId: Number(record.id) };
    }

    async resolve(fileId) {
        let record;
        try {
            record = await FileService.findById(Number(fileId));
        } catch (error) {
            if (Number(error?.statusCode) === 404) return null;
            throw error;
        }
        const absolutePath = FileService.absolutePath(record);
        return fs.existsSync(absolutePath) ? absolutePath : null;
    }
}

module.exports = { AcppReportFileStorage, STORAGE_MODULE };
