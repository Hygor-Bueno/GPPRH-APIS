'use strict';

/**
 * Arquivos das análises do ACPP pelo FileService: módulo ACPP, nome curto,
 * e "sem arquivo" (registro inativo ou fora do disco) vira `null`.
 */

jest.mock('../../../../../../utils/file/file.service', () => ({
    FileService: {
        save: jest.fn(),
        findById: jest.fn(),
        absolutePath: jest.fn(),
    },
}));
jest.mock('fs', () => ({ ...jest.requireActual('fs'), existsSync: jest.fn() }));

const fs = require('fs');
const { FileService } = require('../../../../../../utils/file/file.service');
const { AppError } = require('../../../../../../errors/app.error');
const { AcppReportFileStorage, STORAGE_MODULE } = require('../acpp-report-file.storage');

describe('AcppReportFileStorage', () => {
    const storage = new AcppReportFileStorage();

    beforeEach(() => jest.clearAllMocks());

    it('grava no módulo ACPP, como um arquivo do multer, em nome de quem pediu', async () => {
        FileService.save.mockResolvedValue({ id: '55', file_name: 'acpp-report-000001.pdf' });
        const buffer = Buffer.from('%PDF-1.4');
        const out = await storage.save({ buffer, fileName: 'acpp-report-000001.pdf', mimeType: 'application/pdf' }, 7);
        expect(STORAGE_MODULE).toBe('ACPP');
        expect(FileService.save).toHaveBeenCalledWith(
            { buffer, originalname: 'acpp-report-000001.pdf', mimetype: 'application/pdf', size: buffer.length },
            'ACPP', 7,
        );
        expect(out).toEqual({ fileId: 55 });
    });

    it('resolve: caminho quando o registro está ativo e o arquivo existe', async () => {
        FileService.findById.mockResolvedValue({ id: 55, file_path: 'storage/uploads/ACPP/2026/12/09/abc.pdf' });
        FileService.absolutePath.mockReturnValue('/app/storage/uploads/ACPP/2026/12/09/abc.pdf');
        fs.existsSync.mockReturnValue(true);
        expect(await storage.resolve(55)).toBe('/app/storage/uploads/ACPP/2026/12/09/abc.pdf');
    });

    it('resolve: null se o registro está inativo (404) ou o arquivo saiu do disco', async () => {
        FileService.findById.mockRejectedValueOnce(new AppError('Arquivo não encontrado.', 404));
        expect(await storage.resolve(55)).toBeNull();

        FileService.findById.mockResolvedValue({ id: 55, file_path: 'storage/uploads/ACPP/x.pdf' });
        FileService.absolutePath.mockReturnValue('/app/storage/uploads/ACPP/x.pdf');
        fs.existsSync.mockReturnValue(false);
        expect(await storage.resolve(55)).toBeNull();
    });

    it('resolve: erro de banco não vira "arquivo sumiu"', async () => {
        FileService.findById.mockRejectedValueOnce(new Error('ECONNREFUSED'));
        await expect(storage.resolve(55)).rejects.toThrow('ECONNREFUSED');
    });
});
