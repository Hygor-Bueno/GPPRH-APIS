/**
 * @fileoverview Portas do módulo de termos de ativo (GAPP).
 *
 * `AssetTermRepositoryPort`: persistência de `gapp_asset_term`.
 * `AssetTermStoragePort`: arquivo do termo no `_files` (via FileService).
 *
 * @module modules/global/application/gapp/asset-term/ports/asset-term-repository.port
 */

/* eslint-disable no-unused-vars */
class AssetTermRepositoryPort {
    /** @returns {Promise<{ items: object[], total: number, page: number, limit: number }>} */
    async list(filters) { throw new Error('AssetTermRepositoryPort.list não implementado'); }

    /** @returns {Promise<object|null>} */
    async findById(id) { throw new Error('AssetTermRepositoryPort.findById não implementado'); }

    /** @returns {Promise<boolean>} */
    async activeExists(activeId) { throw new Error('AssetTermRepositoryPort.activeExists não implementado'); }

    /** Quantos outros termos (exceto `ignoreAssetTermId`) usam o arquivo. @returns {Promise<number>} */
    async countFileReferences(fileId, ignoreAssetTermId) { throw new Error('AssetTermRepositoryPort.countFileReferences não implementado'); }

    /** @returns {Promise<{ insertId: number }>} */
    async insert(fields) { throw new Error('AssetTermRepositoryPort.insert não implementado'); }

    /** @returns {Promise<{ updated: number }>} */
    async update(id, fields) { throw new Error('AssetTermRepositoryPort.update não implementado'); }

    /** @returns {Promise<{ deleted: number }>} */
    async delete(id) { throw new Error('AssetTermRepositoryPort.delete não implementado'); }

    /** Vincula (1) ou desvincula (0) o colaborador de um termo. @returns {Promise<{ updated: number }>} */
    async setStatus(id, status) { throw new Error('AssetTermRepositoryPort.setStatus não implementado'); }

    /** Vínculos ativos do colaborador no ativo, o pendente primeiro. @returns {Promise<object[]>} */
    async findActiveLinks(activeId, registration) { throw new Error('AssetTermRepositoryPort.findActiveLinks não implementado'); }

    /** Anexa o documento ao vínculo pendente (só se ainda estiver sem). @returns {Promise<{ updated: number }>} */
    async attachFile(id, fileId, fileName) { throw new Error('AssetTermRepositoryPort.attachFile não implementado'); }

    /**
     * Transação com o ativo travado. `work(tx)` recebe `findActiveLinks(registration)`
     * e `insert(fields)`. @returns {Promise<*>} retorno de `work`, ou `null` sem ativo
     */
    async runLocked(activeId, work) { throw new Error('AssetTermRepositoryPort.runLocked não implementado'); }
}

class AssetTermStoragePort {
    /** @returns {Promise<{ fileId: number, fileName: string }>} */
    async save(file, userId) { throw new Error('AssetTermStoragePort.save não implementado'); }

    /** Soft-delete do arquivo em `_files`. @returns {Promise<void>} */
    async remove(fileId, userId) { throw new Error('AssetTermStoragePort.remove não implementado'); }
}

module.exports = { AssetTermRepositoryPort, AssetTermStoragePort };
