/**
 * @fileoverview Casos de uso dos termos de ativo (gapp_asset_term).
 *
 * Consistência entre o registro e o arquivo:
 * - Tudo que pode recusar a operação (termo/ativo inexistente, arquivo ausente)
 *   é validado ANTES de gravar o arquivo.
 * - Troca de arquivo: o termo passa a apontar para o novo e só então o antigo é liberado.
 * - Vínculo: o termo novo nasce vinculado (`status_term = 1`) e não mexe nos
 *   outros — um ativo pode ter vários colaboradores vinculados ao mesmo tempo.
 *   Desvincular (ou vincular de novo) é decisão do usuário, termo a termo.
 * - Exclusão: a linha sai primeiro e só então o arquivo é liberado — nunca existe
 *   termo apontando para arquivo removido.
 * - O `FileService` deduplica por hash: o mesmo arquivo pode estar em mais de um
 *   termo. Só é liberado quando nenhum outro termo o referencia.
 * - Vínculo sem termo ("Aguardando termo"): linha sem documento. Termo novo de
 *   quem está pendente no ativo anexa na linha dele, sem duplicar o vínculo.
 *   Pendente não se inativa: remove-se (DELETE). Regras em `asset-link.rules`.
 *
 * @module modules/global/application/gapp/asset-term/gapp-asset-term.use-cases
 */

const { AppError } = require('../../../../../errors/app.error');
const {
    normalizeAssignee, normalizeAssigneeList, isPending,
    assertNotLinked, assertStatusChangeAllowed, pendingRow,
} = require('../../../domain/gapp/asset-term/asset-link.rules');

/** `status_term`: 1 = termo ativo (colaborador vinculado ao ativo agora), 0 = inativo. */
const STATUS_ACTIVE = 1;

class GappAssetTermUseCases {
    /**
     * @param {{ repository: import('./ports/asset-term-repository.port').AssetTermRepositoryPort,
     *           storage: import('./ports/asset-term-repository.port').AssetTermStoragePort }} deps
     */
    constructor({ repository, storage }) {
        this.repository = repository;
        this.storage = storage;
    }

    async listAssetTerms(filters = {}) {
        return this.repository.list(filters);
    }

    async getAssetTermById(id) {
        const term = await this.repository.findById(Number(id));
        if (!term) throw new AppError('Termo não encontrado.', 404);
        return term;
    }

    async createAssetTerm(data, file, userId) {
        if (!file) throw new AppError('O arquivo do termo é obrigatório.', 400);
        await this._assertActiveExists(data.active_id_fk);

        const stored = await this.storage.save(file, userId);
        const attachedId = await this._attachToPending(data, stored);
        if (attachedId) return this.getAssetTermById(attachedId);

        const { insertId } = await this.repository.insert({
            reponsible_name: data.reponsible_name,
            reponsible_registration: data.reponsible_registration ?? null,
            status_term: STATUS_ACTIVE,
            created_by: userId,
            active_id_fk: data.active_id_fk,
            file_id_fk: stored.fileId,
            file_name: stored.fileName,
        });
        return this.getAssetTermById(insertId);
    }

    async updateAssetTerm(id, data, file, userId) {
        const current = await this.getAssetTermById(id);
        if (data.active_id_fk != null) await this._assertActiveExists(data.active_id_fk);

        // Campos não enviados mantêm o valor atual; arquivo só muda se vier um novo
        const stored = file ? await this.storage.save(file, userId) : null;
        await this.repository.update(current.asset_term_id, {
            reponsible_name: data.reponsible_name ?? current.reponsible_name,
            reponsible_registration: data.reponsible_registration ?? current.reponsible_registration,
            active_id_fk: data.active_id_fk ?? current.active_id_fk,
            file_id_fk: stored?.fileId ?? current.file_id_fk,
            file_name: stored?.fileName ?? current.file_name,
        });

        if (stored && stored.fileId !== current.file_id_fk) {
            await this._releaseFile(current.file_id_fk, current.asset_term_id, userId);
        }
        return this.getAssetTermById(current.asset_term_id);
    }

    /**
     * Vincula o colaborador ao ativo sem termo ("Aguardando termo"). Com o ativo
     * travado, recusa quem já tem vínculo ativo nele (pendente ou com termo).
     * @throws {AppError} 400 dados inválidos · 404 ativo · 409 GAPP_TERM_ALREADY_LINKED
     */
    async linkWithoutTerm(data, userId) {
        const assignee = normalizeAssignee(data);
        const activeId = Number(data.active_id_fk);
        const insertId = await this.repository.runLocked(activeId, async tx => {
            assertNotLinked(await tx.findActiveLinks(assignee.registration), assignee);
            return (await tx.insert(pendingRow(activeId, assignee, userId))).insertId;
        });
        if (insertId == null) throw new AppError('Ativo não encontrado.', 404);
        return this.getAssetTermById(insertId);
    }

    /** Rascunho do ativo novo (`assignees`): valida antes de gravar o ativo. */
    prepareAssignees(list) {
        return normalizeAssigneeList(list);
    }

    /** Grava o rascunho já validado no ativo recém-criado, todos aguardando termo. */
    async addAssigneesToNewAsset(activeId, assignees, userId) {
        for (const assignee of assignees) await this.repository.insert(pendingRow(activeId, assignee, userId));
    }

    /** Vincula (1) ou desvincula (0) o colaborador de um termo; os demais termos do ativo não mudam. */
    async setTermStatus(id, status) {
        const term = await this.getAssetTermById(id);
        assertStatusChangeAllowed(term, status);
        const next = Number(status) === STATUS_ACTIVE ? STATUS_ACTIVE : 0;
        if (Number(term.status_term) !== next) await this.repository.setStatus(term.asset_term_id, next);
        return this.getAssetTermById(term.asset_term_id);
    }

    async deleteAssetTerm(id, userId) {
        const current = await this.getAssetTermById(id);
        await this.repository.delete(current.asset_term_id);
        await this._releaseFile(current.file_id_fk, current.asset_term_id, userId);
    }

    /**
     * Termo novo de quem está aguardando termo no ativo: o documento entra na
     * linha pendente. Sem matrícula (migração do legado) não há como casar.
     * @returns {Promise<number|null>} id do termo atribuído, ou null para inserir
     * @private
     */
    async _attachToPending(data, stored) {
        const registration = String(data.reponsible_registration ?? '').trim();
        if (!registration) return null;
        const links = await this.repository.findActiveLinks(Number(data.active_id_fk), registration);
        const pending = links.find(isPending);
        if (!pending) return null;
        const { updated } = await this.repository.attachFile(pending.asset_term_id, stored.fileId, stored.fileName);
        return updated ? pending.asset_term_id : null;
    }

    /** @private */
    async _assertActiveExists(activeId) {
        if (!(await this.repository.activeExists(activeId))) {
            throw new AppError('Ativo não encontrado.', 404);
        }
    }

    /**
     * Libera (soft-delete) o arquivo que deixou de ser usado pelo termo.
     * Falha aqui não desfaz a operação principal: o termo já está consistente,
     * no máximo sobra um arquivo sem referência.
     * @private
     */
    async _releaseFile(fileId, assetTermId, userId) {
        if (!fileId) return;
        try {
            if (await this.repository.countFileReferences(fileId, assetTermId) > 0) return;
            await this.storage.remove(fileId, userId);
        } catch (error) {
            console.error(`[gapp-asset-term] Falha ao liberar o arquivo ${fileId}:`, error.message);
        }
    }
}

module.exports = { GappAssetTermUseCases };
