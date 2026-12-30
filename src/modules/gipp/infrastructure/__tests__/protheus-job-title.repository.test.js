const mockCalls = [];
let mockFailCompany = null;

jest.mock('../../../../config/protheus', () => ({
    sql: require('mssql'),
    poolPromise: Promise.resolve({
        request() {
            const inputs = {};
            const request = {
                input(name, _type, value) { inputs[name] = value; return request; },
                async query(sql) {
                    mockCalls.push({ sql, inputs });
                    if (mockFailCompany && sql.includes(`SRJ${mockFailCompany}0`)) throw new Error('fora do ar');
                    return { recordset: [{ registration: inputs.reg0, branch_code: '0208', function_name: 'ACOUGUEIRO' }] };
                },
            };
            return request;
        },
    }),
}));

const { ProtheusJobTitleRepository } = require('../protheus-job-title.repository');

const employee = (company, registration) => ({ company_code: company, branch_code: '0208', registration });

describe('ProtheusJobTitleRepository', () => {
    beforeEach(() => { mockCalls.length = 0; mockFailCompany = null; });

    it('consulta uma vez por empresa, com matrículas sem repetição e por parâmetro', async () => {
        const titles = await new ProtheusJobTitleRepository().findByEmployees([
            employee('02', '000123'), employee('02', '000123'), employee('02', '000456'), employee('06', '000789'),
        ]);
        expect(mockCalls).toHaveLength(2);
        expect(mockCalls[0].inputs).toEqual({ reg0: '000123', reg1: '000456' });
        expect(mockCalls[0].sql).not.toContain('000123');
        expect(titles.get('0208|000123')).toBe('ACOUGUEIRO');
    });

    it('não consulta empresa fora da lista', async () => {
        const titles = await new ProtheusJobTitleRepository().findByEmployees([employee("02; DROP", '1'), employee(null, '2')]);
        expect(titles.size).toBe(0);
        expect(mockCalls).toHaveLength(0);
    });

    it('falha em uma empresa mantém o cargo das outras', async () => {
        mockFailCompany = '06';
        const log = jest.spyOn(console, 'error').mockImplementation(() => {});
        const titles = await new ProtheusJobTitleRepository().findByEmployees([employee('02', '000123'), employee('06', '000789')]);
        expect([...titles.keys()]).toEqual(['0208|000123']);
        log.mockRestore();
    });
});
