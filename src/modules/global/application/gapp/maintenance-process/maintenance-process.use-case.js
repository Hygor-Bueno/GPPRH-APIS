const { AppError } = require('../../../../../errors/app.error');

/** Filtros aceitos na listagem; os demais parâmetros da query são ignorados. */
const TEXT_FILTERS = ['license_plates', 'imei', 'serial_number'];
const DATE_FILTERS = ['date_start', 'date_end'];
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Filtros da listagem: textos sem espaços nas pontas, datas AAAA-MM-DD e
 * status 0/1. Vazio = sem filtro.
 * @throws {AppError} 400 data ou status inválidos
 */
function normalizeFilters(query = {}) {
    const filters = {};
    for (const key of TEXT_FILTERS) {
        const value = String(query[key] ?? '').trim();
        if (value) filters[key] = value.slice(0, 100);
    }
    for (const key of DATE_FILTERS) {
        const value = String(query[key] ?? '').trim();
        if (!value) continue;
        if (!DATE_PATTERN.test(value)) throw new AppError(`O filtro '${key}' deve ser uma data AAAA-MM-DD.`, 400);
        filters[key] = value;
    }
    const status = String(query.status_process ?? '').trim();
    if (status) {
        if (!['0', '1'].includes(status)) throw new AppError("O filtro 'status_process' deve ser 0 ou 1.", 400);
        filters.status_process = Number(status);
    }
    return filters;
}

class MaintenanceProcessUseCases {
    /**
    * @param {Object} deps
    * @param {import('./ports/maitenance-process.repository-ports').MaintenanceProcessRepositoryPorts} deps.repository
    * @param {import('../ports/gapp-user-repository.port').GappUserRepositoryPort} deps.userRepository
    */
    constructor({ repository, userRepository, insuranceRepository }) {
        this.repository = repository;
        this.userRepository = userRepository;
    }

    /** Lista com filtros por placa, IMEI, número de série, abertura e status. */
    async listMaintenanceProcess(query) {
        return await this.repository.listMaintenanceProcess(normalizeFilters(query))
    }

    /** @throws {AppError} 404 processo inexistente */
    async listMaintenanceProcessById(id) {
        const process = await this.repository.listMaintenanceProcessById(Number(id));
        if (!process) throw new AppError('Processo de manutenção não encontrado.', 404);
        return process;
    }

    async createMaitenanceProcess(payload) {
        return await this.repository.createMaitenanceProcess(payload)
    }

    async createMaitenanceProcessLogs(payload) {
        return await this.repository.createMaitenanceProcessLogs(payload)
    }

    async updateMaitenanceProcess(payload, id) {
        return await this.repository.updateMaitenanceProcess(payload, id)
    }

    async updateMaitenanceProcessLogs(payload, id) {
        return await this.repository.updateMaitenanceProcessLogs(payload, id)
    }
}
module.exports = { MaintenanceProcessUseCases, normalizeFilters }