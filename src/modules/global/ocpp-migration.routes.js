/**
 * @fileoverview Rotas das migrações TEMPORÁRIAS do OCPP: planilhas de
 * ocorrências (`/occurrences`), B.O.s do legado `GIPP.gbo` (`/police-reports`) e a
 * planilha de vínculos ocorrência × B.O. (`/links`) e os documentos
 * complementares dos B.O.s (`/documents`).
 * Roteador próprio só para sair de uma vez (uma linha no `routes.js`) quando
 * a migração terminar — roteiro em `docs/ocpp-migracao-ocorrencias.md`.
 *
 * Acesso: só `SYSTEM_OWNER`. Prefixo: `/api/v1/global/ocpp/migration`.
 * Planilhas são lidas em memória (não ficam gravadas); os PDFs dos B.O.s vão
 * para o armazenamento de sempre (`FileService`, módulo OCPP).
 *
 * @module modules/global/ocpp-migration.routes
 */

const express = require('express');
const multer = require('multer');
const authMiddleware = require('../../middlewares/auth.middleware');
const { canAny } = require('../../middlewares/permission.middleware');
const { asyncHandler } = require('../../middlewares/async-handler.middleware');
const { validate } = require('../../middlewares/validate.middleware');
const { upload: fileUpload } = require('../../utils/file/file.service');
const schema = require('../../schemas/ocpp-migration.schema');
const occurrences = require('./controllers/ocpp-migration/ocpp-occurrence-migration.controller');
const reports = require('./controllers/ocpp-migration/ocpp-police-report-migration.controller');
const links = require('./controllers/ocpp-migration/ocpp-link-migration.controller');
const documents = require('./controllers/ocpp-migration/ocpp-document-migration.controller');

const router = express.Router();

const sheets = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 10 * 1024 * 1024, files: 20 },
});

/** PDFs por requisição — a tela manda em lotes deste tamanho. */
const MAX_PDFS = 20;

router.use(authMiddleware, canAny(['SYSTEM_OWNER']));

// ─── Planilhas de ocorrências ────────────────────────────────────────────────
const occ = express.Router();
occ.get('/summary', asyncHandler(occurrences.summary));
occ.get('/maps', asyncHandler(occurrences.listMaps));
occ.put('/maps', validate(schema.setMapSchema), asyncHandler(occurrences.setMap));
occ.delete('/maps', validate(schema.deleteMapSchema, 'query'), asyncHandler(occurrences.deleteMap));
occ.get('/unmapped/:kind', asyncHandler(occurrences.unmapped));
occ.get('/keyword-preview', validate(schema.keywordPreviewSchema, 'query'), asyncHandler(occurrences.previewKeyword));
occ.post('/import', sheets.array('files', 20), asyncHandler(occurrences.importFiles));
occ.post('/validate', asyncHandler(occurrences.validate));
occ.post('/migrate', asyncHandler(occurrences.migrate));
occ.post('/retry', asyncHandler(occurrences.retry));
occ.get('/date-fixes', asyncHandler(occurrences.dateFixes));
occ.post('/date-fixes', asyncHandler(occurrences.applyDateFixes));
occ.get('/', validate(schema.listSchema, 'query'), asyncHandler(occurrences.list));
occ.get('/:id', asyncHandler(occurrences.get));
occ.patch('/:id', validate(schema.patchSchema), asyncHandler(occurrences.patch));
occ.patch('/:id/ignore', asyncHandler(occurrences.ignore));
occ.patch('/:id/restore', asyncHandler(occurrences.restore));
router.use('/occurrences', occ);

// ─── Planilha de vínculos ocorrência × B.O. ──────────────────────────────────
const lnk = express.Router();
lnk.get('/summary', asyncHandler(links.summary));
lnk.post('/import', sheets.array('files', 20), asyncHandler(links.importFiles));
lnk.post('/validate', asyncHandler(links.validate));
lnk.post('/migrate', asyncHandler(links.migrate));
lnk.post('/retry', asyncHandler(links.retry));
lnk.get('/', validate(schema.listSchema, 'query'), asyncHandler(links.list));
lnk.get('/search/occurrences', validate(schema.linkSearchSchema, 'query'), asyncHandler((req, res) => links.search(req, res, 'occurrences')));
lnk.get('/search/reports', validate(schema.linkSearchSchema, 'query'), asyncHandler((req, res) => links.search(req, res, 'reports')));
lnk.get('/:id', asyncHandler(links.get));
lnk.patch('/:id', validate(schema.linkPatchSchema), asyncHandler(links.patch));
lnk.patch('/:id/ignore', asyncHandler(links.ignore));
lnk.patch('/:id/restore', asyncHandler(links.restore));
router.use('/links', lnk);

// ─── B.O.s do legado (GIPP.gbo) ──────────────────────────────────────────────
const bo = express.Router();
bo.get('/summary', asyncHandler(reports.summary));
bo.get('/maps', asyncHandler(reports.listMaps));
bo.put('/maps', validate(schema.setReportMapSchema), asyncHandler(reports.setMap));
bo.delete('/maps', validate(schema.deleteReportMapSchema, 'query'), asyncHandler(reports.deleteMap));
bo.get('/unmapped/:kind', asyncHandler(reports.unmapped));
bo.get('/employees', validate(schema.migrationEmployeesSchema, 'query'), asyncHandler(reports.searchEmployees));
bo.get('/legacy-employees', validate(schema.legacyEmployeesSchema, 'query'), asyncHandler(reports.searchLegacyEmployees));
bo.get('/managers', asyncHandler(reports.listManagers));
bo.post('/managers', asyncHandler(reports.addManagers));
bo.delete('/managers', validate(schema.managerDeleteSchema, 'query'), asyncHandler(reports.deleteManager));
bo.get('/keyword-preview', validate(schema.keywordPreviewSchema, 'query'), asyncHandler(reports.previewKeyword));
bo.post('/load', asyncHandler(reports.loadLegacy));
bo.post('/files', fileUpload.array('files', MAX_PDFS), asyncHandler(reports.uploadFiles));
bo.post('/validate', asyncHandler(reports.validate));
bo.post('/migrate', asyncHandler(reports.migrate));
bo.post('/retry', asyncHandler(reports.retry));
bo.get('/', validate(schema.listSchema, 'query'), asyncHandler(reports.list));
bo.get('/:id', asyncHandler(reports.get));
bo.patch('/:id', validate(schema.reportPatchSchema), asyncHandler(reports.patch));
bo.put('/:id/representative', validate(schema.representativeSchema), asyncHandler(reports.setRepresentative));
bo.post('/:id/file', fileUpload.single('file'), asyncHandler(reports.attachFile));
bo.get('/:id/file', asyncHandler(reports.file));
bo.patch('/:id/ignore', asyncHandler(reports.ignore));
bo.patch('/:id/restore', asyncHandler(reports.restore));
router.use('/police-reports', bo);

// ─── Documentos complementares dos B.O.s ─────────────────────────────────────
const doc = express.Router();
doc.get('/summary', asyncHandler(documents.summary));
doc.post('/files', fileUpload.array('files', MAX_PDFS), asyncHandler(documents.upload));
doc.post('/validate', asyncHandler(documents.validate));
doc.post('/migrate', asyncHandler(documents.migrate));
doc.post('/retry', asyncHandler(documents.retry));
doc.get('/', validate(schema.listSchema, 'query'), asyncHandler(documents.list));
doc.get('/:id', asyncHandler(documents.get));
doc.get('/:id/file', asyncHandler(documents.file));
doc.patch('/:id', validate(schema.documentPatchSchema), asyncHandler(documents.patch));
doc.patch('/:id/ignore', asyncHandler(documents.ignore));
doc.patch('/:id/restore', asyncHandler(documents.restore));
router.use('/documents', doc);

module.exports = router;
