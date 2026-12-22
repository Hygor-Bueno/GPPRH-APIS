/**
 * @fileoverview Casos de uso do OCPP com repositórios em memória:
 * naturezas, ocorrências + histórico e boletins de ocorrência.
 *
 * O que é protegido aqui:
 * - natureza desativada não entra em ocorrência nova, mas a antiga continua;
 * - finalizar/reabrir/marcar processo grava UMA linha no histórico;
 * - reabrir exige motivo; ocorrência finalizada não recebe atualização (409);
 * - atualização precisa de descrição ou mídia (até 10: PDF, imagem, MP4); não existe exclusão;
 * - lote com um arquivo recusado não grava nenhum; mídia de outra ação não é removida nem aberta;
 * - B.O. sem PDF ou com arquivo que não é PDF é recusado ANTES de gravar;
 * - vincular B.O. exige OCPP_CREATE_OCCURRENCE; o PDF só sai para quem pode vê-lo;
 * - filial e representante (filial + matrícula) precisam existir no Protheus.
 */

const { OcppNatureUseCases } = require('../nature/ocpp-nature.use-cases');
const { OcppLookupUseCases } = require('../lookup/ocpp-lookup.use-cases');
const { OcppOccurrenceUseCases } = require('../occurrence/ocpp-occurrence.use-cases');
const { OcppPoliceReportUseCases } = require('../police-report/ocpp-police-report.use-cases');
const { employeeKey } = require('../ports/ocpp-external.ports');
const { sniffAttachment } = require('../../../domain/ocpp/ocpp.rules');
const { AppError } = require('../../../../../errors/app.error');

const NOW = new Date(2026, 11, 9, 10, 0, 0);

// ─── Dublês ──────────────────────────────────────────────────────────────────

class FakeNatures {
    constructor() {
        this.rows = [
            { id: 1, title: 'Furto', description: 'Furto em loja', generates_bo: true, insurance_covered: false, active: true },
            { id: 2, title: 'Antiga', description: 'Fora de uso', generates_bo: false, insurance_covered: false, active: false },
        ];
    }
    async list() { return this.rows; }
    async findById(id) { return this.rows.find(r => r.id === id) ?? null; }
    async insert(n) {
        if (this.rows.some(r => r.title === n.title)) {
            throw new AppError('Já existe uma natureza com esse título.', 409, { code: 'OCPP_NATURE_TITLE_TAKEN' });
        }
        const id = this.rows.length + 1;
        this.rows.push({ id, ...n, generates_bo: Boolean(n.generates_bo), insurance_covered: Boolean(n.insurance_covered), active: true });
        return id;
    }
    async update(id, changes) {
        const row = this.rows.find(r => r.id === id);
        Object.assign(row, changes, 'active' in changes ? { active: Boolean(changes.active) } : {});
    }
}

class FakeOccurrences {
    constructor() {
        this.rows = [];
        this.updates = [];
        this.mediaSeq = 0;
    }
    async list() { return { rows: this.rows, total: this.rows.length }; }
    async findById(id) { const r = this.rows.find(o => o.id === id); return r ? { ...r } : null; }
    async insert(o, by) {
        const id = this.rows.length + 1;
        this.rows.push({ id, ...o, status: 0, resulted_in_criminal_proceedings: false, created_by: by });
        return id;
    }
    async update(id, changes) { Object.assign(this.rows.find(o => o.id === id), changes); }
    async changeStatus({ id, from, to, pendingReason, description, actionDate }, by) {
        const row = this.rows.find(o => o.id === id);
        if (row.status !== from) return false;
        row.status = to;
        row.pending_reason = pendingReason ?? null;
        await this.insertUpdate({ occurrence_id_fk: id, update_type: 0, action_date: actionDate, description }, [], by);
        return true;
    }
    async changeCriminalProceedings({ id, from, to, description, actionDate }, by) {
        const row = this.rows.find(o => o.id === id);
        if (Number(row.resulted_in_criminal_proceedings) !== from) return false;
        row.resulted_in_criminal_proceedings = Boolean(to);
        await this.insertUpdate({ occurrence_id_fk: id, update_type: 0, action_date: actionDate, description }, [], by);
        return true;
    }
    async listUpdates(id) { return this.updates.filter(u => u.occurrence_id_fk === id).reverse(); }
    async findUpdate(occurrenceId, updateId) {
        return this.updates.find(u => u.id === updateId && u.occurrence_id_fk === occurrenceId) ?? null;
    }
    async insertUpdate(u, fileIds, by) {
        const id = this.updates.length + 1;
        // Gravada "agora" (NOW): é daqui que conta a janela de 1 hora para corrigir.
        this.updates.push({ id, ...u, media: [], created_by: by, created_at: '2026-12-09T10:00:00' });
        this._addMedia(id, fileIds);
        return id;
    }
    async updateUpdate(id, changes, { addFileIds, removeMediaIds }) {
        const row = this.updates.find(u => u.id === id);
        Object.assign(row, changes);
        row.media = row.media.filter(m => !removeMediaIds.includes(m.id));
        this._addMedia(id, addFileIds);
    }
    async findMedia(updateId, mediaId) {
        return this.updates.find(u => u.id === updateId)?.media.find(m => m.id === mediaId) ?? null;
    }
    _addMedia(updateId, fileIds) {
        const row = this.updates.find(u => u.id === updateId);
        for (const fileId of fileIds) row.media.push({ id: ++this.mediaSeq, update_id_fk: updateId, file_id_fk: fileId });
    }
}

class FakeReports {
    constructor() { this.rows = []; this.lastFilters = null; }
    async list(filters) { this.lastFilters = filters; return { rows: this.rows, total: this.rows.length }; }
    async findById(id) { const r = this.rows.find(x => x.id === id); return r ? { ...r } : null; }
    async listByOccurrence(id) { return this.rows.filter(r => r.occurrence_id_fk === id); }
    async countSameNumber(number, excludeId) { return this.rows.filter(r => r.report_number === number && r.id !== excludeId).length; }
    async insert(r, by) { const id = this.rows.length + 1; this.rows.push({ id, ...r, created_by: by }); return id; }
    async update(id, changes) { Object.assign(this.rows.find(r => r.id === id), changes); }
}

class FakeDirectory {
    constructor() {
        this.searchEmployees = jest.fn(async ({ search }) => this.employees
            .filter(e => e.name.includes(search)));
        this.employees = [
            { branch_code: '0202', registration: '002351', name: 'MARIA SILVA', active: true },
            { branch_code: '0601', registration: '002351', name: 'JOSE SOUZA', active: true },
        ];
    }
    async listBranches() {
        return [{ code: '0202', description: 'LOJA 02' }, { code: '0601', description: 'JOBAL' }];
    }
    async findEmployees(keys) {
        const map = new Map();
        for (const k of keys) {
            const e = this.employees.find(x => x.branch_code === k.branch_code && x.registration === k.registration);
            if (e) map.set(employeeKey(e.branch_code, e.registration), e);
        }
        return map;
    }
}

/** Grava no "_files" só o que passou pela checagem de tipo — como o adapter real. */
class FakeAttachments {
    constructor() { this.saved = []; }
    async check(file, allowed) {
        const kind = sniffAttachment(file.buffer);
        if (!kind || !allowed.includes(kind)) throw new AppError('tipo', 400, { code: 'OCPP_FILE_NOT_PDF' });
    }
    async save(file, userId, allowed) {
        await this.check(file, allowed);
        this.saved.push(file);
        return { fileId: 100 + this.saved.length, fileName: file.originalname };
    }
    async resolve(fileId) { return { absolutePath: `/x/${fileId}`, fileName: 'f.pdf', mimeType: 'application/pdf' }; }
}

const PDF = { buffer: Buffer.from('%PDF-1.7 conteudo'), originalname: 'bo.pdf' };
const PNG = { buffer: Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]), originalname: 'foto.png' };
const MP4 = { buffer: Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from('ftypisom')]), originalname: 'camera.mp4' };
const FAKE_PDF = { buffer: Buffer.from('<html>não sou pdf</html>'), originalname: 'bo.pdf' };

const OPERATOR = { id: 10, permissions: ['OCPP_VIEW_OCCURRENCE', 'OCPP_CREATE_OCCURRENCE', 'OCPP_UPDATE_OCCURRENCE'] };
const BO_ONLY = { id: 20, permissions: ['OCPP_BO_VIEW', 'OCPP_BO_CREATE', 'OCPP_BO_UPDATE'] };
const BOTH = { id: 30, permissions: ['OCPP_CREATE_OCCURRENCE', 'OCPP_BO_CREATE', 'OCPP_BO_UPDATE'] };
const VIEWER = { id: 40, permissions: ['OCPP_VIEW_OCCURRENCE'] };

function setup() {
    const natureRepo = new FakeNatures();
    const occurrenceRepo = new FakeOccurrences();
    const reportRepo = new FakeReports();
    const directory = new FakeDirectory();
    const attachments = new FakeAttachments();
    const clock = { now: NOW };
    const now = () => clock.now;

    const natures = new OcppNatureUseCases({ natures: natureRepo });
    const lookup = new OcppLookupUseCases({ directory });
    const occurrences = new OcppOccurrenceUseCases({ occurrences: occurrenceRepo, natures, lookup, attachments, now });
    const reports = new OcppPoliceReportUseCases({ reports: reportRepo, occurrences, natures, lookup, attachments, now });
    occurrences.policeReports = reports;
    return { natures, occurrences, reports, natureRepo, occurrenceRepo, reportRepo, directory, attachments, clock };
}

const NEW_OCCURRENCE = { occurred_at: '2026-12-08T15:30', branch_code: '0202', nature_id: 1, title: 'Tentativa de furto', description: 'x' };

async function expectError(promise, status, code) {
    await expect(promise).rejects.toMatchObject(code ? { statusCode: status, code } : { statusCode: status });
}

// ─── Naturezas ───────────────────────────────────────────────────────────────

describe('naturezas', () => {
    it('cria com flags 0/1 e devolve booleano', async () => {
        const { natures } = setup();
        const created = await natures.create({ title: ' Colisão ', description: 'Batida', generates_bo: '1' }, OPERATOR);
        expect(created).toMatchObject({ title: 'Colisão', generates_bo: true, insurance_covered: false, active: true });
    });

    it('desativa sem apagar', async () => {
        const { natures, natureRepo } = setup();
        await natures.setActive(1, 0, OPERATOR);
        expect(natureRepo.rows.find(r => r.id === 1).active).toBe(false);
    });

    it('404 para natureza inexistente', async () => {
        await expectError(setup().natures.get(99), 404, 'OCPP_NATURE_NOT_FOUND');
    });
});

// ─── Ocorrências ─────────────────────────────────────────────────────────────

describe('ocorrências', () => {
    it('nasce em andamento, sem processo, com nome da filial', async () => {
        const { occurrences } = setup();
        const o = await occurrences.create(NEW_OCCURRENCE, OPERATOR);
        expect(o).toMatchObject({
            status: 0, resulted_in_criminal_proceedings: false, branch_code: '0202', branch_name: 'LOJA 02',
            occurred_at: '2026-12-08 15:30:00', police_reports: [], updates: [],
        });
    });

    it('recusa natureza desativada, filial fora do Protheus e fato no futuro', async () => {
        const { occurrences } = setup();
        await expectError(occurrences.create({ ...NEW_OCCURRENCE, nature_id: 2 }, OPERATOR), 400, 'OCPP_NATURE_INACTIVE');
        await expectError(occurrences.create({ ...NEW_OCCURRENCE, branch_code: '9999' }, OPERATOR), 400, 'OCPP_BRANCH_NOT_FOUND');
        await expectError(occurrences.create({ ...NEW_OCCURRENCE, occurred_at: '2026-12-10' }, OPERATOR), 400, 'OCPP_DATE_IN_FUTURE');
    });

    it('editar mantém a natureza antiga mesmo que tenha sido desativada', async () => {
        const { occurrences, natures } = setup();
        const o = await occurrences.create(NEW_OCCURRENCE, OPERATOR);
        await natures.setActive(1, 0, OPERATOR);
        const edited = await occurrences.update(o.id, { nature_id: 1, title: 'Novo título' }, OPERATOR);
        expect(edited.title).toBe('Novo título');
        await expectError(occurrences.update(o.id, { nature_id: 2 }, OPERATOR), 400, 'OCPP_NATURE_INACTIVE');
    });

    it('finalizar grava uma linha no histórico; repetir não duplica', async () => {
        const { occurrences, occurrenceRepo } = setup();
        const o = await occurrences.create(NEW_OCCURRENCE, OPERATOR);
        await occurrences.setStatus(o.id, { status: 1 }, OPERATOR);
        await occurrences.setStatus(o.id, { status: 1 }, OPERATOR);
        expect(occurrenceRepo.updates.map(u => u.description)).toEqual(['Ocorrência finalizada.']);
        expect(occurrenceRepo.updates[0]).toMatchObject({ created_by: OPERATOR.id, action_date: '2026-12-09 10:00:00' });
    });

    it('reabrir sem motivo é 400; com motivo grava o motivo', async () => {
        const { occurrences, occurrenceRepo } = setup();
        const o = await occurrences.create(NEW_OCCURRENCE, OPERATOR);
        await occurrences.setStatus(o.id, { status: 1 }, OPERATOR);
        await expectError(occurrences.setStatus(o.id, { status: 0 }, OPERATOR), 400, 'OCPP_REOPEN_REASON_REQUIRED');
        const reopened = await occurrences.setStatus(o.id, { status: 0, reason: 'Cliente voltou' }, OPERATOR);
        expect(reopened.status).toBe(0);
        expect(occurrenceRepo.updates.at(-1).description).toBe('Ocorrência reaberta: Cliente voltou');
    });

    it('pendente: grava o que falta, continua editável, filtra na lista e só sai resolvendo', async () => {
        const { occurrences, occurrenceRepo } = setup();
        const o = await occurrences.create(NEW_OCCURRENCE, OPERATOR);
        await expectError(occurrences.setStatus(o.id, { status: 2 }, OPERATOR), 400, 'OCPP_PENDING_REASON_REQUIRED');
        const pending = await occurrences.setStatus(o.id, { status: 2, reason: 'Aguardando B.O. da delegacia' }, OPERATOR);
        expect(pending).toMatchObject({ status: 2, pending_reason: 'Aguardando B.O. da delegacia' });
        expect(occurrenceRepo.updates.at(-1).description).toBe('Ocorrência marcada como pendente: Aguardando B.O. da delegacia');
        await occurrences.setCriminalProceedings(o.id, 1, OPERATOR);
        await expectError(occurrences.setStatus(o.id, { status: 1 }, OPERATOR), 409, 'OCPP_OCCURRENCE_PENDING');
        const resolved = await occurrences.setStatus(o.id, { status: 0, reason: 'B.O. recebido' }, OPERATOR);
        expect(resolved).toMatchObject({ status: 0, pending_reason: null });
        expect(occurrenceRepo.updates.at(-1).description).toBe('Pendência resolvida: B.O. recebido');
    });

    it('indicativo de processo pode mudar depois e entra no histórico', async () => {
        const { occurrences, occurrenceRepo } = setup();
        const o = await occurrences.create(NEW_OCCURRENCE, OPERATOR);
        const marked = await occurrences.setCriminalProceedings(o.id, 1, OPERATOR);
        expect(marked.resulted_in_criminal_proceedings).toBe(true);
        await occurrences.setCriminalProceedings(o.id, 0, OPERATOR);
        expect(occurrenceRepo.updates.map(u => u.description)).toEqual([
            'Ocorrência gerou processo.', 'Marcação "gerou processo" retirada da ocorrência.',
        ]);
    });
});

// ─── Atualizações ────────────────────────────────────────────────────────────

describe('atualizações da ocorrência', () => {
    it('tipo (ação/atualização) é obrigatório no lançamento e corrigível; linha do sistema é atualização', async () => {
        const { occurrences, occurrenceRepo } = setup();
        const o = await occurrences.create(NEW_OCCURRENCE, OPERATOR);
        await expectError(occurrences.createUpdate(o.id, { action_date: '2026-12-09T09:00', description: 'x' }, [], OPERATOR), 400, 'OCPP_UPDATE_TYPE_INVALID');
        await expectError(occurrences.createUpdate(o.id, { update_type: '2', action_date: '2026-12-09T09:00', description: 'x' }, [], OPERATOR), 400, 'OCPP_UPDATE_TYPE_INVALID');
        const u = await occurrences.createUpdate(o.id, { update_type: '1', action_date: '2026-12-09T09:00', description: 'x' }, [], OPERATOR);
        expect(u.update_type).toBe(1);
        expect((await occurrences.updateUpdate(o.id, u.id, { update_type: '0' }, [], OPERATOR)).update_type).toBe(0);
        await occurrences.setCriminalProceedings(o.id, 1, OPERATOR);
        expect(occurrenceRepo.updates.at(-1)).toMatchObject({ update_type: 0, description: 'Ocorrência gerou processo.' });
    });

    it('lança com descrição e/ou várias mídias (PDF, imagem e MP4), na ordem enviada', async () => {
        const { occurrences } = setup();
        const o = await occurrences.create(NEW_OCCURRENCE, OPERATOR);
        const a = await occurrences.createUpdate(o.id, { update_type: 1, action_date: '2026-12-09T09:00', description: 'Imagens arquivadas.' }, [], OPERATOR);
        const b = await occurrences.createUpdate(o.id, { update_type: 1, action_date: '2026-12-09T09:10' }, [PNG, MP4, PDF], OPERATOR);
        expect(a).toMatchObject({ description: 'Imagens arquivadas.', media: [] });
        expect(b.media.map(m => m.file_id_fk)).toEqual([101, 102, 103]);
    });

    it('mais de 10 mídias ou um arquivo recusado no lote: 400 e nada é gravado', async () => {
        const { occurrences, attachments } = setup();
        const o = await occurrences.create(NEW_OCCURRENCE, OPERATOR);
        const eleven = Array.from({ length: 11 }, () => PNG);
        await expectError(occurrences.createUpdate(o.id, { update_type: 1, action_date: '2026-12-09T09:00' }, eleven, OPERATOR), 400, 'OCPP_UPDATE_MEDIA_LIMIT');
        await expectError(occurrences.createUpdate(o.id, { update_type: 1, action_date: '2026-12-09T09:00' }, [PNG, FAKE_PDF], OPERATOR), 400, 'OCPP_FILE_NOT_PDF');
        expect(attachments.saved).toHaveLength(0);
    });

    it('sem descrição e sem anexo é 400', async () => {
        const { occurrences } = setup();
        const o = await occurrences.create(NEW_OCCURRENCE, OPERATOR);
        await expectError(occurrences.createUpdate(o.id, { update_type: 1, action_date: '2026-12-09T09:00', description: '  ' }, [], OPERATOR), 400, 'OCPP_UPDATE_EMPTY');
    });

    it('ocorrência finalizada não recebe atualização nem correção, e nada é gravado', async () => {
        const { occurrences, attachments } = setup();
        const o = await occurrences.create(NEW_OCCURRENCE, OPERATOR);
        const u = await occurrences.createUpdate(o.id, { update_type: 1, action_date: '2026-12-09T09:00', description: 'a' }, [], OPERATOR);
        await occurrences.setStatus(o.id, { status: 1 }, OPERATOR);
        await expectError(occurrences.createUpdate(o.id, { update_type: 1, action_date: '2026-12-09T09:30' }, [PNG], OPERATOR), 409, 'OCPP_OCCURRENCE_CLOSED');
        await expectError(occurrences.updateUpdate(o.id, u.id, { description: 'b' }, [], OPERATOR), 409, 'OCPP_OCCURRENCE_CLOSED');
        expect(attachments.saved).toHaveLength(0);
    });

    it('ocorrência finalizada só reabre: não edita, não marca processo, não recebe B.O.', async () => {
        const { occurrences, reports } = setup();
        const o = await occurrences.create(NEW_OCCURRENCE, OPERATOR);
        const r = await reports.create(NEW_REPORT, PDF, BO_ONLY);
        await occurrences.setStatus(o.id, { status: 1 }, OPERATOR);
        await expectError(occurrences.update(o.id, { title: 'Outro' }, OPERATOR), 409, 'OCPP_OCCURRENCE_CLOSED');
        await expectError(occurrences.setCriminalProceedings(o.id, 1, OPERATOR), 409, 'OCPP_OCCURRENCE_CLOSED');
        await expectError(reports.setOccurrence(r.id, o.id, BOTH), 409, 'OCPP_OCCURRENCE_CLOSED');
        await expectError(reports.create({ ...NEW_REPORT, occurrence_id: o.id }, PDF, BOTH), 409, 'OCPP_OCCURRENCE_CLOSED');
        await occurrences.setStatus(o.id, { status: 0, reason: 'Novo fato' }, OPERATOR);
        expect((await occurrences.update(o.id, { title: 'Outro' }, OPERATOR)).title).toBe('Outro');
    });

    it('corrige texto, acrescenta e tira mídias, mas não deixa a atualização vazia', async () => {
        const { occurrences } = setup();
        const o = await occurrences.create(NEW_OCCURRENCE, OPERATOR);
        const u = await occurrences.createUpdate(o.id, { update_type: 1, action_date: '2026-12-09T09:00' }, [PNG, PDF], OPERATOR);
        const [first, second] = u.media.map(m => m.id);
        await expectError(occurrences.updateUpdate(o.id, u.id, { remove_media_ids: [first, second] }, [], OPERATOR), 400, 'OCPP_UPDATE_EMPTY');
        const fixed = await occurrences.updateUpdate(o.id, u.id, { description: 'Corrigido', remove_media_ids: `${first}` }, [MP4], OPERATOR);
        expect(fixed.description).toBe('Corrigido');
        expect(fixed.media.map(m => m.id)).toEqual([second, 3]);
    });

    it('não tira mídia de outra ação nem passa de 10 na correção', async () => {
        const { occurrences } = setup();
        const o = await occurrences.create(NEW_OCCURRENCE, OPERATOR);
        const a = await occurrences.createUpdate(o.id, { update_type: 1, action_date: '2026-12-09T09:00' }, [PNG], OPERATOR);
        const b = await occurrences.createUpdate(o.id, { update_type: 1, action_date: '2026-12-09T09:05' }, Array.from({ length: 9 }, () => PNG), OPERATOR);
        await expectError(occurrences.updateUpdate(o.id, b.id, { remove_media_ids: [a.media[0].id] }, [], OPERATOR), 404, 'OCPP_UPDATE_MEDIA_NOT_FOUND');
        await expectError(occurrences.updateUpdate(o.id, b.id, {}, [PNG, PNG], OPERATOR), 400, 'OCPP_UPDATE_MEDIA_LIMIT');
        await expect(occurrences.updateUpdate(o.id, b.id, { remove_media_ids: [b.media[0].id] }, [PNG, PNG], OPERATOR))
            .resolves.toMatchObject({ media: expect.any(Array) });
    });

    it('só corrige até 1 hora depois de gravada, e nada é gravado depois disso', async () => {
        const { occurrences, clock, attachments } = setup();
        const o = await occurrences.create(NEW_OCCURRENCE, OPERATOR);
        const u = await occurrences.createUpdate(o.id, { update_type: 1, action_date: '2026-12-09T09:00', description: 'a' }, [], OPERATOR);
        clock.now = new Date(2026, 11, 9, 10, 59, 0);
        await expect(occurrences.updateUpdate(o.id, u.id, { description: 'b' }, [], OPERATOR)).resolves.toMatchObject({ description: 'b' });
        clock.now = new Date(2026, 11, 9, 11, 1, 0);
        await expectError(occurrences.updateUpdate(o.id, u.id, { description: 'c' }, [PNG], OPERATOR), 409, 'OCPP_UPDATE_EDIT_EXPIRED');
        expect(attachments.saved).toHaveLength(0);
    });

    it('atualização de outra ocorrência não é encontrada pela URL errada', async () => {
        const { occurrences } = setup();
        const a = await occurrences.create(NEW_OCCURRENCE, OPERATOR);
        const b = await occurrences.create(NEW_OCCURRENCE, OPERATOR);
        const u = await occurrences.createUpdate(a.id, { update_type: 1, action_date: '2026-12-09T09:00' }, [PNG], OPERATOR);
        const mediaId = u.media[0].id;
        await expectError(occurrences.updateMediaFile(b.id, u.id, mediaId), 404, 'OCPP_UPDATE_NOT_FOUND');
        await expectError(occurrences.updateMediaFile(a.id, u.id, 999), 404, 'OCPP_UPDATE_MEDIA_NOT_FOUND');
        await expect(occurrences.updateMediaFile(a.id, u.id, mediaId)).resolves.toMatchObject({ absolutePath: `/x/${u.media[0].file_id_fk}` });
    });
});

// ─── Boletins de ocorrência ──────────────────────────────────────────────────

const NEW_REPORT = {
    nature_id: 1, report_number: 'BO-123/2026', report_date: '2026-12-08', branch_code: '0202',
    representative_branch_code: '0202', representative_mat: '002351',
};

describe('boletins de ocorrência', () => {
    it('natureza é obrigatória e ativa no lançamento; na edição só confere se mudou', async () => {
        const { reports, reportRepo } = setup();
        const { nature_id, ...noNature } = NEW_REPORT;
        await expectError(reports.create(noNature, PDF, BO_ONLY), 400, 'OCPP_NATURE_NOT_FOUND');
        await expectError(reports.create({ ...NEW_REPORT, nature_id: 2 }, PDF, BO_ONLY), 400, 'OCPP_NATURE_INACTIVE');
        const r = await reports.create({ ...NEW_REPORT, nature_id: String(nature_id) }, PDF, BO_ONLY);
        expect(r.nature_id_fk).toBe(1);
        reportRepo.rows[0].nature_id_fk = 2; // natureza desativada depois do lançamento
        await expect(reports.update(r.id, { nature_id: '2', report_number: 'BO-9' }, null, BO_ONLY)).resolves.toMatchObject({ report_number: 'BO-9' });
    });

    it('lança avulso com PDF e devolve nome da filial e do representante', async () => {
        const { reports } = setup();
        const r = await reports.create(NEW_REPORT, PDF, BO_ONLY);
        expect(r).toMatchObject({
            occurrence_id_fk: null, file_id_fk: 101, branch_name: 'LOJA 02',
            representative_name: 'MARIA SILVA', warnings: [],
        });
    });

    it('sem PDF, ou com arquivo que não é PDF, é recusado antes de gravar', async () => {
        const { reports, reportRepo, attachments } = setup();
        await expectError(reports.create(NEW_REPORT, null, BO_ONLY), 400, 'OCPP_FILE_REQUIRED');
        await expectError(reports.create(NEW_REPORT, FAKE_PDF, BO_ONLY), 400);
        await expectError(reports.create(NEW_REPORT, PNG, BO_ONLY), 400);
        expect(reportRepo.rows).toHaveLength(0);
        expect(attachments.saved).toHaveLength(0);
    });

    it('representante é filial + matrícula: a mesma matrícula em outra filial é outra pessoa', async () => {
        const { reports } = setup();
        const r = await reports.create({ ...NEW_REPORT, representative_branch_code: '0601' }, PDF, BO_ONLY);
        expect(r.representative_name).toBe('JOSE SOUZA');
        await expectError(
            reports.create({ ...NEW_REPORT, representative_branch_code: '0601', representative_mat: '999999' }, PDF, BO_ONLY),
            400, 'OCPP_EMPLOYEE_NOT_FOUND',
        );
    });

    it('número repetido avisa, não bloqueia', async () => {
        const { reports } = setup();
        await reports.create(NEW_REPORT, PDF, BO_ONLY);
        const second = await reports.create(NEW_REPORT, PDF, BO_ONLY);
        expect(second.warnings).toEqual(['REPORT_NUMBER_EXISTS']);
    });

    it('vincular no lançamento exige OCPP_CREATE_OCCURRENCE (só consultar não basta)', async () => {
        const { reports, occurrences } = setup();
        const o = await occurrences.create(NEW_OCCURRENCE, OPERATOR);
        const viewerWithBo = { id: 50, permissions: ['OCPP_VIEW_OCCURRENCE', 'OCPP_BO_CREATE'] };
        await expectError(reports.create({ ...NEW_REPORT, occurrence_id: o.id }, PDF, viewerWithBo), 403, 'OCPP_LINK_FORBIDDEN');
    });

    it('vincular no lançamento exige OCPP_CREATE_OCCURRENCE; com ela, aparece no detalhe da ocorrência', async () => {
        const { reports, occurrences } = setup();
        const o = await occurrences.create(NEW_OCCURRENCE, OPERATOR);
        await expectError(reports.create({ ...NEW_REPORT, occurrence_id: o.id }, PDF, BO_ONLY), 403, 'OCPP_LINK_FORBIDDEN');
        await expectError(reports.create({ ...NEW_REPORT, occurrence_id: 999 }, PDF, BOTH), 404, 'OCPP_OCCURRENCE_NOT_FOUND');
        const r = await reports.create({ ...NEW_REPORT, occurrence_id: o.id }, PDF, BOTH);
        const detail = await occurrences.get(o.id);
        expect(detail.police_reports.map(x => x.id)).toEqual([r.id]);
        expect(detail.police_reports[0].representative_name).toBe('MARIA SILVA');
    });

    it('vincula e desvincula depois', async () => {
        const { reports, occurrences } = setup();
        const o = await occurrences.create(NEW_OCCURRENCE, OPERATOR);
        const r = await reports.create(NEW_REPORT, PDF, BO_ONLY);
        expect((await reports.setOccurrence(r.id, o.id, BOTH)).occurrence_id_fk).toBe(o.id);
        expect((await reports.setOccurrence(r.id, null, BOTH)).occurrence_id_fk).toBeNull();
    });

    it('PDF: quem só vê ocorrências abre apenas B.O. vinculado', async () => {
        const { reports, occurrences } = setup();
        const o = await occurrences.create(NEW_OCCURRENCE, OPERATOR);
        const loose = await reports.create(NEW_REPORT, PDF, BO_ONLY);
        const linked = await reports.create({ ...NEW_REPORT, occurrence_id: o.id }, PDF, BOTH);
        await expectError(reports.file(loose.id, VIEWER), 403);
        await expect(reports.file(linked.id, VIEWER)).resolves.toMatchObject({ mimeType: 'application/pdf' });
        await expect(reports.file(loose.id, BO_ONLY)).resolves.toBeTruthy();
        await expect(reports.file(loose.id, { id: 1, permissions: ['SYSTEM_OWNER'] })).resolves.toBeTruthy();
    });

    it('edição troca o PDF e revalida o representante só se mudou', async () => {
        const { reports, directory } = setup();
        const r = await reports.create(NEW_REPORT, PDF, BO_ONLY);
        const spy = jest.spyOn(directory, 'findEmployees');
        const edited = await reports.update(r.id, { report_number: 'BO-124/2026' }, PDF, BO_ONLY);
        expect(edited).toMatchObject({ report_number: 'BO-124/2026', file_id_fk: 102 });
        // Só a busca de nomes da resposta; nenhuma validação extra.
        expect(spy.mock.calls.every(([keys]) => keys.length === 1)).toBe(true);
        await expectError(reports.update(r.id, { representative_mat: '000001' }, null, BO_ONLY), 400, 'OCPP_EMPLOYEE_NOT_FOUND');
    });

    it('filtro por nome do representante vira pares filial+matrícula; sem achado no Protheus, ainda busca o nome do GIPP antigo no B.O.', async () => {
        const { reports, reportRepo } = setup();
        await reports.create(NEW_REPORT, PDF, BO_ONLY);
        await reports.list({ representative_name: 'MARIA' });
        expect(reportRepo.lastFilters.representative_keys).toEqual([{ branch_code: '0202', registration: '002351' }]);
        expect(reportRepo.lastFilters.representative_name).toBe('MARIA');
        await reports.list({ representative_name: 'NINGUEM' });
        expect(reportRepo.lastFilters).toMatchObject({ representative_keys: [], representative_name: 'NINGUEM' });
    });
});
