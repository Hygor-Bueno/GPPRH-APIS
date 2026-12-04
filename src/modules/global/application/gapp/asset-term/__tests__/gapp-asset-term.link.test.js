/**
 * @fileoverview Vínculo sem termo ("Aguardando termo"): linha sem documento,
 * um vínculo ativo por colaborador no ativo, atribuir o termo na mesma linha,
 * e pendente que não se inativa.
 */

const { GappAssetTermUseCases } = require('../gapp-asset-term.use-cases');

const PENDING = { asset_term_id: 9, reponsible_name: 'Bruno', reponsible_registration: '000456', status_term: 1, active_id_fk: 42, file_id_fk: null, file_name: null };
const SIGNED = { ...PENDING, asset_term_id: 8, file_id_fk: 100, file_name: 'termo.pdf' };
const FILE = { originalname: 'novo.pdf', buffer: Buffer.from('x') };
const LINK = { active_id_fk: 42, reponsible_name: '  Bruno ', reponsible_registration: '000456' };

function makeDeps({ links = [], activeExists = true, attached = 1 } = {}) {
    const tx = {
        findActiveLinks: jest.fn().mockResolvedValue(links),
        insert: jest.fn().mockResolvedValue({ insertId: 9 }),
    };
    const repository = {
        runLocked: jest.fn((activeId, work) => (activeExists ? work(tx) : Promise.resolve(null))),
        findById: jest.fn().mockResolvedValue(PENDING),
        activeExists: jest.fn().mockResolvedValue(activeExists),
        findActiveLinks: jest.fn().mockResolvedValue(links),
        attachFile: jest.fn().mockResolvedValue({ updated: attached }),
        insert: jest.fn().mockResolvedValue({ insertId: 10 }),
        setStatus: jest.fn().mockResolvedValue({ updated: 1 }),
        delete: jest.fn().mockResolvedValue({ deleted: 1 }),
        countFileReferences: jest.fn().mockResolvedValue(0),
    };
    const storage = { save: jest.fn().mockResolvedValue({ fileId: 200, fileName: 'novo.pdf' }), remove: jest.fn() };
    return { tx, repository, storage, useCases: new GappAssetTermUseCases({ repository, storage }) };
}

describe('GappAssetTermUseCases — vínculo sem termo', () => {
    test('cria a linha sem documento, ativa, com o ativo travado', async () => {
        const { useCases, repository, tx } = makeDeps();
        await useCases.linkWithoutTerm(LINK, 476);
        expect(repository.runLocked).toHaveBeenCalledWith(42, expect.any(Function));
        expect(tx.findActiveLinks).toHaveBeenCalledWith('000456');
        expect(tx.insert).toHaveBeenCalledWith({
            reponsible_name: 'Bruno', reponsible_registration: '000456', status_term: 1,
            created_by: 476, active_id_fk: 42, file_id_fk: null, file_name: null,
        });
    });

    test('recusa quem já está vinculado ao ativo — pendente ou com termo (409)', async () => {
        for (const link of [PENDING, SIGNED]) {
            const { useCases, tx } = makeDeps({ links: [link] });
            await expect(useCases.linkWithoutTerm(LINK, 476)).rejects.toMatchObject({ statusCode: 409, code: 'GAPP_TERM_ALREADY_LINKED' });
            expect(tx.insert).not.toHaveBeenCalled();
        }
    });

    test('matrícula obrigatória e com até 7 caracteres; zeros à esquerda preservados', async () => {
        const { useCases, tx } = makeDeps();
        await expect(useCases.linkWithoutTerm({ ...LINK, reponsible_registration: '' }, 1)).rejects.toMatchObject({ statusCode: 400 });
        await expect(useCases.linkWithoutTerm({ ...LINK, reponsible_registration: '12345678' }, 1)).rejects.toMatchObject({ statusCode: 400 });
        await useCases.linkWithoutTerm({ ...LINK, reponsible_registration: '0000012' }, 1);
        expect(tx.insert.mock.calls[0][0].reponsible_registration).toBe('0000012');
    });

    test('ativo inexistente: 404', async () => {
        const { useCases } = makeDeps({ activeExists: false });
        await expect(useCases.linkWithoutTerm(LINK, 1)).rejects.toMatchObject({ statusCode: 404 });
    });

    test('termo novo de quem está pendente anexa o documento na linha dele', async () => {
        const { useCases, repository } = makeDeps({ links: [PENDING] });
        await useCases.createAssetTerm(LINK, FILE, 476);
        expect(repository.attachFile).toHaveBeenCalledWith(9, 200, 'novo.pdf');
        expect(repository.insert).not.toHaveBeenCalled();
    });

    test('pendente já atribuído por outra pessoa no meio: cria termo novo', async () => {
        const { useCases, repository } = makeDeps({ links: [PENDING], attached: 0 });
        await useCases.createAssetTerm(LINK, FILE, 476);
        expect(repository.insert).toHaveBeenCalledWith(expect.objectContaining({ file_id_fk: 200, reponsible_registration: '000456' }));
    });

    test('quem já tem termo com documento ganha outro termo (como antes)', async () => {
        const { useCases, repository } = makeDeps({ links: [SIGNED] });
        await useCases.createAssetTerm(LINK, FILE, 476);
        expect(repository.attachFile).not.toHaveBeenCalled();
        expect(repository.insert).toHaveBeenCalled();
    });

    test('pendente não se inativa (409); reativar é nada a fazer', async () => {
        const { useCases, repository } = makeDeps();
        await expect(useCases.setTermStatus(9, 0)).rejects.toMatchObject({ statusCode: 409, code: 'GAPP_TERM_PENDING_UNLINK' });
        await useCases.setTermStatus(9, 1);
        expect(repository.setStatus).not.toHaveBeenCalled();
    });

    test('remover o pendente apaga a linha sem mexer em arquivo', async () => {
        const { useCases, repository, storage } = makeDeps();
        await useCases.deleteAssetTerm(9, 476);
        expect(repository.delete).toHaveBeenCalledWith(9);
        expect(storage.remove).not.toHaveBeenCalled();
    });

    test('rascunho do ativo novo: valida a lista e grava todos aguardando termo', async () => {
        const { useCases, repository } = makeDeps();
        expect(() => useCases.prepareAssignees([{ name: 'A', registration: '1' }, { name: 'B', registration: '1' }])).toThrow(/repetido/);
        expect(useCases.prepareAssignees(undefined)).toEqual([]);
        const items = useCases.prepareAssignees([{ name: 'Ana', registration: '000123' }]);
        await useCases.addAssigneesToNewAsset(120, items, 476);
        expect(repository.insert).toHaveBeenCalledWith(expect.objectContaining({ active_id_fk: 120, file_id_fk: null, status_term: 1, created_by: 476 }));
    });
});
