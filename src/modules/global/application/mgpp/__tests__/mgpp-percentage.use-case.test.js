/**
 * @fileoverview Setor do MGPP gravado junto com subdivisões e encarregados:
 * listas normalizadas, pelo menos um encarregado, uma pessoa em um setor só,
 * e só encarregado novo é checado no Protheus.
 */

const { MgppPercentageUseCase } = require('../percentage/mgpp-percentage.use-case');
const { MgppPercentageRepositoryPort } = require('../percentage/ports/mgpp-percentage-repositoy-port');

class FakePercentageRepository extends MgppPercentageRepositoryPort {
    constructor(current = [], assignments = []) {
        super();
        this.current = current;
        this.assignments = assignments;
        this.findAssignments = jest.fn(async () => this.assignments);
        this.create = jest.fn(async () => ({ insertId: 10 }));
        this.update = jest.fn(async (id) => ({ id_uptaded: id }));
    }
    async getTotalpercentageSector() { return 0; }
    async findCurrentEmployees() { return this.current; }
}

const ACTIVE = { registration: '002351', branch_code: '0201', ra_demissa: '' };
const USER = { id: 476 };
const SECTOR = { branch_code: '0201', costcenter_code: '1227', value_percentage_sale: 10, value_percentage_loss: 1, value_sector_percentage: 20 };
const EMPLOYEE = { employee_branch_code: '0201', employee_mat: '002351', employee_name: ' Fulano ' };

function setup({ current = [], assignments = [], protheus = [ACTIVE] } = {}) {
    const repository = new FakePercentageRepository(current, assignments);
    const organizationRepository = { findOrganizationBatch: jest.fn(async () => protheus) };
    return { repository, organizationRepository, useCases: new MgppPercentageUseCase({ repository, organizationRepository }) };
}

describe('MGPP — setor com subdivisões e encarregados', () => {
    it('cria o setor com as listas normalizadas, sem repetidos', async () => {
        const { useCases, repository } = setup();
        await useCases.create({
            ...SECTOR,
            subdivisions: [{ sub_code: 1228, sub_name: ' Balcão ' }, { sub_code: '1228', sub_name: 'Outra' }],
            employees: [EMPLOYEE, EMPLOYEE],
        }, USER);

        const [, extras] = repository.create.mock.calls[0];
        expect(extras).toEqual({
            subdivisions: [{ sub_code: '1228', sub_name: 'Balcão' }],
            employees: [{ employee_branch_code: '0201', employee_mat: '002351', employee_name: 'Fulano' }],
        });
        expect(repository.create.mock.calls[0][0].id_user_fk).toBe(476);
    });

    it('exige pelo menos um encarregado no POST e no PUT', async () => {
        const { useCases, repository } = setup();
        await expect(useCases.create({ ...SECTOR }, USER)).rejects.toMatchObject({ statusCode: 400, code: 'MGPP_EMPLOYEE_REQUIRED' });
        await expect(useCases.update(7, { ...SECTOR, employees: [] }, USER)).rejects.toMatchObject({ code: 'MGPP_EMPLOYEE_REQUIRED' });
        expect(repository.create).not.toHaveBeenCalled();
        expect(repository.update).not.toHaveBeenCalled();
    });

    it('recusa quem já é encarregado de outro setor (mesma loja ou outra), excluindo o próprio setor', async () => {
        const assignments = [{ employee_mat: '002351', employee_name: 'Fulano', branch_code: '0601', costcenter_code: '123' }];
        const { useCases, repository, organizationRepository } = setup({ assignments });
        await expect(useCases.update(7, { ...SECTOR, employees: [EMPLOYEE] }, USER))
            .rejects.toMatchObject({ statusCode: 409, code: 'MGPP_EMPLOYEE_ALREADY_ASSIGNED', details: { assignments } });
        expect(repository.findAssignments).toHaveBeenCalledWith([expect.objectContaining({ employee_mat: '002351' })], 7);
        expect(organizationRepository.findOrganizationBatch).not.toHaveBeenCalled();
        expect(repository.update).not.toHaveBeenCalled();
    });

    it('no PUT só checa no Protheus quem ainda não está vinculado', async () => {
        const current = [{ employee_branch_code: '0201', employee_mat: '002351' }];
        const { useCases, organizationRepository } = setup({ current });
        await useCases.update(7, { ...SECTOR, employees: [EMPLOYEE] }, USER);

        expect(organizationRepository.findOrganizationBatch).not.toHaveBeenCalled();
    });

    it('recusa encarregado novo demitido ou de outra filial, sem gravar nada', async () => {
        const dismissed = setup({ protheus: [{ ...ACTIVE, ra_demissa: '20261015' }] });
        await expect(dismissed.useCases.create({ ...SECTOR, employees: [EMPLOYEE] }, USER))
            .rejects.toMatchObject({ statusCode: 400, code: 'MGPP_EMPLOYEE_NOT_ACTIVE' });
        expect(dismissed.repository.create).not.toHaveBeenCalled();

        const otherBranch = setup({ protheus: [{ ...ACTIVE, branch_code: '0601' }] });
        await expect(otherBranch.useCases.create({ ...SECTOR, employees: [EMPLOYEE] }, USER))
            .rejects.toMatchObject({ code: 'MGPP_EMPLOYEE_NOT_ACTIVE' });
    });

    it('recusa formato inválido: matrícula sem zeros, código com espaço, não-lista', async () => {
        const { useCases } = setup();
        await expect(useCases.create({ ...SECTOR, employees: [{ ...EMPLOYEE, employee_mat: 2351 }] }, USER))
            .rejects.toMatchObject({ statusCode: 400, code: 'MGPP_SECTOR_EXTRAS_INVALID' });
        await expect(useCases.create({ ...SECTOR, subdivisions: [{ sub_code: 'BAL CAO', sub_name: 'x' }] }, USER))
            .rejects.toMatchObject({ statusCode: 400 });
        await expect(useCases.create({ ...SECTOR, subdivisions: 'x' }, USER))
            .rejects.toMatchObject({ statusCode: 400 });
    });
});
