class MaintenanceProcessRepositoryPorts {
    /** @param {{ license_plates?, imei?, serial_number?, date_start?, date_end?, status_process? }} filters */
    listMaintenanceProcess(filters) { throw new Error('Not implemented'); }

    /** Processo + `process_logs` + `holders` (vínculos ativos do ativo), ou `null`. @param {number} id */
    listMaintenanceProcessById(id) { throw new Error('Not implemented'); }

    /** @param {object} payload */
    createMaitenanceProcess(payload, user) { throw new Error('Not implemented'); }

    /** @param {object} payload */
    createMaitenanceProcessLogs(payload) { throw new Error('Not implemented'); }

    /** @param {object} payload */
    /** @param {number} id */
    updateMaitenanceProcess(payload, id) { throw new Error('Not implemented'); }

    /** @param {object} payload */
    /** @param {number} id */
    updateMaitenanceProcessLogs(payload, id) { throw new Error('Not implemented'); }

    /** Em andamento → cancelado (2). @returns {Promise<{ updated: number }>} */
    cancelMaintenanceProcess(id) { throw new Error('Not implemented'); }
}

module.exports = { MaintenanceProcessRepositoryPorts }