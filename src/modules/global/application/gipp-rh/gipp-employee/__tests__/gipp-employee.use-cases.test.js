const { GippEmployeeUseCases, normalizeText, MAX_PAGE_SIZE } = require('../gipp-employee.use-cases');
const { GippEmployeeRepositoryPort } = require('../ports/gipp-employee-repository.port');
const { AppError } = require('../../../../../../errors/app.error');

const ROW = {
    EmployeeID: 'E00042',
    EmployeeName: 'MARIA SILVA SOUZA',
    EmployeeAdmiss: '20260201',
    EmployeeDemiss: null,
    CostCenterCode: '19905',
    CostCenterDescription: 'LOJA',
    BranchCode: '0202',
    BranchName: 'BOLONHA',
    CompanyName: 'EMPRESA 02',
    CompanyCNPJ: '00000000000000',
};

function makeFakeRepository(overrides = {}) {
    const repo = new GippEmployeeRepositoryPort();
    repo.findEmployeesPaginated = jest.fn().mockResolvedValue([{ ...ROW, CurrentPage: 1, TotalPages: 1, TotalRecords: 1 }]);
    repo.findEmployeeByKey = jest.fn().mockResolvedValue(ROW);
    return Object.assign(repo, overrides);
}

describe('normalizeText', () => {
    it('grava como a tabela: maiúsculo, sem acento, espaços simples', () => {
        expect(normalizeText('  joão  da   conceição ')).toBe('JOAO DA CONCEICAO');
    });
    it('vazio vira null', () => {
        expect(normalizeText('   ')).toBeNull();
        expect(normalizeText(undefined)).toBeNull();
    });
});

describe('GippEmployeeUseCases.getEmployeesPaginated', () => {
    it('aplica padrões de página e normaliza os filtros', async () => {
        const repository = makeFakeRepository();
        const useCases = new GippEmployeeUseCases({ repository });

        await useCases.getEmployeesPaginated({ name: 'Maria Conceição', cnpj: '11.222.333/0001-44', status: 'a', type: 'estagiario' });

        expect(repository.findEmployeesPaginated).toHaveBeenCalledWith({
            page: 1,
            pageSize: 50,
            name: 'MARIA CONCEICAO',
            costCenter: null,
            branch: null,
            cnpj: '11222333000144',
            status: 'A',
            type: 'ESTAGIARIO',
        });
    });

    it('limita o tamanho da página', async () => {
        const repository = makeFakeRepository();
        const useCases = new GippEmployeeUseCases({ repository });

        await useCases.getEmployeesPaginated({ page: '3', pageSize: '5000' });

        const filters = repository.findEmployeesPaginated.mock.calls[0][0];
        expect(filters.page).toBe(3);
        expect(filters.pageSize).toBe(MAX_PAGE_SIZE);
    });

    it('recusa filial fora do formato de 4 dígitos', async () => {
        const useCases = new GippEmployeeUseCases({ repository: makeFakeRepository() });
        await expect(useCases.getEmployeesPaginated({ branch: '202' })).rejects.toMatchObject({ statusCode: 400 });
    });

    it('recusa status desconhecido', async () => {
        const useCases = new GippEmployeeUseCases({ repository: makeFakeRepository() });
        await expect(useCases.getEmployeesPaginated({ status: 'X' })).rejects.toBeInstanceOf(AppError);
    });
});

describe('GippEmployeeUseCases.getEmployeeByKey', () => {
    it('busca pela filial + matrícula (matrícula em maiúsculo)', async () => {
        const repository = makeFakeRepository();
        const useCases = new GippEmployeeUseCases({ repository });

        const employee = await useCases.getEmployeeByKey('0202', 'e00042');

        expect(repository.findEmployeeByKey).toHaveBeenCalledWith('0202', 'E00042');
        expect(employee).toEqual(ROW);
    });

    it('404 quando não existe', async () => {
        const repository = makeFakeRepository({ findEmployeeByKey: jest.fn().mockResolvedValue(null) });
        const useCases = new GippEmployeeUseCases({ repository });

        await expect(useCases.getEmployeeByKey('0202', 'E99999')).rejects.toMatchObject({ statusCode: 404 });
    });

    it('400 para filial ou matrícula inválida', async () => {
        const useCases = new GippEmployeeUseCases({ repository: makeFakeRepository() });
        await expect(useCases.getEmployeeByKey('22', 'E00042')).rejects.toMatchObject({ statusCode: 400 });
        await expect(useCases.getEmployeeByKey('0202', 'E-000042')).rejects.toMatchObject({ statusCode: 400 });
    });
});
