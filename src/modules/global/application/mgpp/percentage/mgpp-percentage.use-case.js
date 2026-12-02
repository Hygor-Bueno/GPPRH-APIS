const { AppError } = require('../../../../../errors/app.error');
const { normalizeSectorExtras, assertHasEmployees, newEmployees } = require('../../../domain/mgpp/sector-extras.rules');

class MgppPercentageUseCase {
    /**
    * @param {Object} deps
    * @param {import('./ports/mgpp-percentage-repositoy-port').MgppPercentageRepositoryPort} deps.repository
    * @param {import('../../employee/ports/protheus-organization-repository.port').ProtheusOrganizationRepositoryPort} deps.organizationRepository
    */
    constructor({ repository, organizationRepository }) {
        this.repository = repository;
        this.organizationRepository = organizationRepository;
    }

    /**
     * Uma pessoa é encarregada de UM setor por vez: nem outro setor da mesma
     * loja, nem setor de outra loja.
     */
    async _assertNotAssignedElsewhere(idPercentage, employees) {
        const taken = await this.repository.findAssignments(employees, idPercentage);
        if (!taken.length) return;
        const where = taken.map(t => `${t.employee_name ?? t.employee_mat} (${t.employee_mat}) no setor ${t.costcenter_code} da loja ${t.branch_code}`);
        throw new AppError(`Encarregado já vinculado a outro setor: ${where.join('; ')}.`, 409, {
            code: 'MGPP_EMPLOYEE_ALREADY_ASSIGNED',
            details: { assignments: taken },
        });
    }

    /** Lista, unicidade e Protheus — nesta ordem (o Protheus é a checagem cara). */
    async _checkExtras(idPercentage, data) {
        const extras = normalizeSectorExtras(data);
        assertHasEmployees(extras);
        await this._assertNotAssignedElsewhere(idPercentage, extras.employees);
        await this._assertNewEmployeesActive(idPercentage, extras.employees);
        return extras;
    }

    /**
     * Encarregado NOVO no setor precisa existir e estar ativo no Protheus,
     * na filial informada. Quem já está vinculado não é checado de novo.
     */
    async _assertNewEmployeesActive(idPercentage, employees) {
        if (!employees?.length) return;
        const current = idPercentage ? await this.repository.findCurrentEmployees(idPercentage) : [];
        const added = newEmployees(employees, current);
        if (!added.length) return;

        const rows = await this.organizationRepository.findOrganizationBatch(
            added.map(e => ({ registration: e.employee_mat, branch_code: e.employee_branch_code })));
        const active = e => rows.some(r => r.registration === e.employee_mat && r.branch_code === e.employee_branch_code && !r.ra_demissa);
        const refused = added.filter(e => !active(e));
        if (refused.length) {
            throw new AppError(`Funcionário não encontrado ou demitido no Protheus: ${refused.map(e => `${e.employee_mat} (filial ${e.employee_branch_code})`).join(', ')}.`, 400, {
                code: 'MGPP_EMPLOYEE_NOT_ACTIVE',
                details: { employees: refused },
            });
        }
    }

    async _validatePercentage(branchCode, costcenterCode, newPercentage, isUpdate) {
        const totalPecentage = await this.repository.getTotalpercentageSector(branchCode, costcenterCode);
        if (totalPecentage > 100 || (Number(newPercentage) + Number(totalPecentage)) > 100) throw new AppError(`A soma dos percentuais dos setores deve ser igual a 100%. Total atual: ${totalPecentage}%.`, 400)
    }

    async list() {
        const res = this.repository.list();
        return res
    }
    
    async listByCode(code) {
        const res = this.repository.listByCode(code);
        return res
    }

    async create(data, user) {
        await this._validatePercentage(data.branch_code, data.costcenter_code, data.value_sector_percentage);
        const extras = await this._checkExtras(null, data);
        const payload = { ...data, id_user_fk: user.id };
        const res = this.repository.create(payload, extras);
        return res
    }

    async update(id, data, user) {
        await this._validatePercentage(data.branch_code, data.costcenter_code, data.value_sector_percentage, true);
        const extras = await this._checkExtras(id, data);
        const payload = { ...data, id_user_fk: user.id };
        const res = this.repository.update(id, payload, extras);
        return res
    }
}

module.exports = { MgppPercentageUseCase }