/**
 * PDF de B.O. e anexo de ocorrência (módulo OCPP) não saem pela rota genérica
 * `/files/:fileId` — que exige só sessão e tem ids sequenciais. Saem só por
 * `/ocpp/.../file`, com permissão.
 *
 * `FileService` é dublado porque o módulo real abre pool MySQL no import.
 */

const express = require('express');
const request = require('supertest');

jest.mock('../../../../utils/file/file.service', () => ({
    FileService: {
        findById: jest.fn(),
        absolutePath: jest.fn(),
        softDelete: jest.fn(),
    },
}));

const { FileService } = require('../../../../utils/file/file.service');
const filesController = require('../files.controller');

function app() {
    const a = express();
    a.get('/files/:fileId', filesController.serveFile);
    a.delete('/files/:fileId', (req, res, next) => { req.user = { id: 1 }; next(); }, filesController.deleteFile);
    a.use((err, req, res, next) => res.status(err.statusCode || 500).json({ message: err.message }));
    return a;
}

describe('arquivos do OCPP na rota genérica', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        FileService.findById.mockResolvedValue({ id: 12, file_path: 'storage/uploads/OCPP/2026/12/09/abc.pdf' });
    });

    it('OCPP está na lista de módulos restritos', () => {
        expect(filesController.RESTRICTED_MODULES.has('OCPP')).toBe(true);
    });

    it('não sai: 404, como se não existisse', async () => {
        const res = await request(app()).get('/files/12');
        expect(res.status).toBe(404);
        expect(FileService.absolutePath).not.toHaveBeenCalled();
    });

    it('nem pode ser apagado por ela', async () => {
        const res = await request(app()).delete('/files/12');
        expect(res.status).toBe(404);
        expect(FileService.softDelete).not.toHaveBeenCalled();
    });
});
