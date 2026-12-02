class MgppPercentageRepositoryPort {
    /**
     * @param {number} accessCode - `_user.id` do usuário autenticado.
     */
    list() { throw new Error('Not implemented'); }
    /**
     * @param {number} code 
     */
    listByCode(code) { throw new Error('Not implemented'); }

    getTotalpercentageSector(branchCode, costcenterCode) { throw new Error('Not implemented'); }

    /**
     * Vínculos de encarregado vigentes do setor.
     * @param {number} idPercentage
     * @returns {Promise<{ employee_branch_code: string, employee_mat: string }[]>}
     */
    findCurrentEmployees(idPercentage) { throw new Error('Not implemented'); }

    /**
     * Vínculos vigentes dessas pessoas fora do setor `excludeId`, em qualquer loja.
     * @param {{ employee_branch_code: string, employee_mat: string }[]} employees
     * @param {?number} excludeId
     * @returns {Promise<{ employee_mat: string, employee_name: ?string, branch_code: string, costcenter_code: string }[]>}
     */
    findAssignments(employees, excludeId) { throw new Error('Not implemented'); }

    /**
     * @param {object} data
     * @param {{ subdivisions?: object[], employees?: object[] }} [extras] - gravados na mesma transação
     */
    create(data, extras) { throw new Error('Not implemented'); }

    /**
     * @param {number} id
     * @param {object} data
     * @param {{ subdivisions?: object[], employees?: object[] }} [extras] - gravados na mesma transação
     */
    update(id, data, extras) { throw new Error('Not implemented'); }
}

module.exports = { MgppPercentageRepositoryPort }