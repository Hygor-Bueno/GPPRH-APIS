const { errorHandler } = require('../error.middleware');
const { AppError } = require('../../errors/app.error');

function mockRes() {
    const res = {};
    res.status = jest.fn().mockReturnValue(res);
    res.json = jest.fn().mockReturnValue(res);
    return res;
}

describe('errorHandler middleware', () => {
    const req = {};
    const next = jest.fn();

    beforeEach(() => {
        jest.spyOn(console, 'error').mockImplementation(() => {}); // silencia console.error nos testes
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    it('should respond with AppError status and message', () => {
        const res = mockRes();
        const err = new AppError('Not found', 404);

        errorHandler(err, req, res, next);

        expect(res.status).toHaveBeenCalledWith(404);
        expect(res.json).toHaveBeenCalledWith(
            expect.objectContaining({ error: true, message: 'Not found' })
        );
    });

    it('logs the database message kept as text in details (5xx), never in the response', () => {
        const res = mockRes();
        const err = new AppError('Erro ao acessar a fila de análises.', 500, { code: 'ACPP_REPORT_DB_ERROR', details: "Unknown column 'summary' in 'field list'" });

        errorHandler(err, { method: 'GET', originalUrl: '/global/acpp/reports' }, res, next);

        expect(console.error).toHaveBeenCalledWith('[server] AppError 5xx:', expect.objectContaining({
            code: 'ACPP_REPORT_DB_ERROR', cause: "Unknown column 'summary' in 'field list'",
        }));
        expect(JSON.stringify(res.json.mock.calls[0][0])).not.toContain('Unknown column');
    });

    it('should respond with 500 for generic errors', () => {
        const res = mockRes();
        const err = new Error('Something broke');

        errorHandler(err, req, res, next);

        expect(res.status).toHaveBeenCalledWith(500);
        expect(res.json).toHaveBeenCalledWith(
            expect.objectContaining({ error: true, message: 'Erro interno do servidor. Tente novamente mais tarde.' })
        );
    });

    it('should not expose internal details for generic errors', () => {
        const res = mockRes();
        const err = new Error('DB password: secret123');

        errorHandler(err, req, res, next);

        const body = res.json.mock.calls[0][0];
        expect(body.message).toBe('Erro interno do servidor. Tente novamente mais tarde.'); // mensagem genérica
        expect(JSON.stringify(body)).not.toContain('secret123'); // sem vazar detalhes
    });

    it('should include fields when AppError has fields', () => {
        const res = mockRes();
        const err = new AppError('Validation failed', 400);
        err.fields = ['name', 'email'];

        errorHandler(err, req, res, next);

        const body = res.json.mock.calls[0][0];
        expect(body.fields).toEqual(['name', 'email']);
    });
});
