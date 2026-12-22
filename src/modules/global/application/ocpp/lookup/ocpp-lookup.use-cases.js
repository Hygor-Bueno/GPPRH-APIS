/**
 * @fileoverview Filiais e colaboradores do Protheus para o OCPP: validação do
 * que vai ser gravado e nomes para exibição. Não tem rota própria — os
 * seletores da tela usam as rotas de filial/colaborador que já existem.
 *
 * Usado pelos casos de uso de ocorrência e de B.O. para:
 * - recusar filial / representante que não existe no Protheus (400);
 * - preencher `branch_name` e `representative_name` nas respostas.
 *
 * O nome é só exibição: se o Protheus não responder, a listagem sai sem ele
 * (e registra no log) em vez de falhar inteira. A validação de gravação, essa
 * sim, falha — não se grava referência que não deu para conferir.
 *
 * @module modules/global/application/ocpp/lookup/ocpp-lookup.use-cases
 */

const { AppError } = require('../../../../../errors/app.error');
const { OcppErrorCode } = require('../../../domain/ocpp/ocpp.enums');
const { employeeKey } = require('../ports/ocpp-external.ports');

class OcppLookupUseCases {
    /** @param {{ directory: import('../ports/ocpp-external.ports').OcppProtheusDirectoryPort }} deps */
    constructor({ directory }) {
        this.directory = directory;
    }

    /**
     * Pares filial + matrícula dos colaboradores cujo nome contém `name` —
     * filtro de B.O. por nome do representante (o nome mora no Protheus).
     * @returns {Promise<{branch_code: string, registration: string}[]>}
     */
    async employeeKeysByName(name, limit) {
        const rows = await this.directory.searchEmployees({ search: name, branch_code: null, limit });
        return rows.map(e => ({ branch_code: e.branch_code, registration: e.registration }));
    }

    /** @throws {AppError} 400 filial inexistente no Protheus */
    async assertBranch(code) {
        const branches = await this.directory.listBranches();
        const branch = branches.find(b => b.code === code);
        if (!branch) {
            throw new AppError(`Filial ${code} não encontrada no Protheus.`, 400, { code: OcppErrorCode.BranchNotFound });
        }
        return branch;
    }

    /**
     * Representante = colaborador do Protheus, identificado por filial + matrícula.
     * Desligado é aceito (B.O. antigo, colaborador que saiu depois).
     * @throws {AppError} 400 colaborador inexistente
     */
    async assertEmployee(branchCode, registration) {
        const found = await this.directory.findEmployees([{ branch_code: branchCode, registration }]);
        const employee = found.get(employeeKey(branchCode, registration));
        if (!employee) {
            throw new AppError(
                `Colaborador de matrícula ${registration} não encontrado na filial ${branchCode} do Protheus.`,
                400,
                { code: OcppErrorCode.EmployeeNotFound },
            );
        }
        return employee;
    }

    /** `code → description`; vazio se o Protheus não responder. */
    async branchNames() {
        try {
            const branches = await this.directory.listBranches();
            return new Map(branches.map(b => [b.code, b.description]));
        } catch (error) {
            console.error('[ocpp] Filiais do Protheus indisponíveis para exibição:', error.message);
            return new Map();
        }
    }

    /** `branch|matrícula → colaborador`; vazio se o Protheus não responder. */
    async employeeNames(keys) {
        try {
            return await this.directory.findEmployees(keys);
        } catch (error) {
            console.error('[ocpp] Colaboradores do Protheus indisponíveis para exibição:', error.message);
            return new Map();
        }
    }
}

module.exports = { OcppLookupUseCases };
