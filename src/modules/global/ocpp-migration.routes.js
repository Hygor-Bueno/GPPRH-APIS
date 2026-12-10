/**
 * @fileoverview Rotas da migração TEMPORÁRIA das planilhas de ocorrências para
 * o OCPP. Roteador próprio só para sair de uma vez (uma linha no `routes.js`)
 * quando a migração terminar — roteiro em `docs/ocpp-migracao-ocorrencias.md`.
 *
 * Acesso: só `SYSTEM_OWNER`. Prefixo: `/api/v1/global/ocpp/migration/occurrences`.
 * As planilhas são lidas em memória (não ficam gravadas).
 *
 * @module modules/global/ocpp-migration.routes
 */

const express = require('express');
const multer = require('multer');
const authMiddleware = require('../../middlewares/auth.middleware');
const { canAny } = require('../../middlewares/permission.middleware');
const { asyncHandler } = require('../../middlewares/async-handler.middleware');
const { validate } = require('../../middlewares/validate.middleware');
const schema = require('../../schemas/ocpp-migration.schema');
const controller = require('./controllers/ocpp-migration/ocpp-occurrence-migration.controller');

const router = express.Router();

const sheets = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 10 * 1024 * 1024, files: 20 },
});

router.use(authMiddleware, canAny(['SYSTEM_OWNER']));

router.get('/summary', asyncHandler(controller.summary));
router.get('/maps', asyncHandler(controller.listMaps));
router.put('/maps', validate(schema.setMapSchema), asyncHandler(controller.setMap));
router.delete('/maps', validate(schema.deleteMapSchema, 'query'), asyncHandler(controller.deleteMap));
router.get('/unmapped/:kind', asyncHandler(controller.unmapped));
router.post('/import', sheets.array('files', 20), asyncHandler(controller.importFiles));
router.post('/validate', asyncHandler(controller.validate));
router.post('/migrate', asyncHandler(controller.migrate));
router.post('/retry', asyncHandler(controller.retry));
router.get('/', validate(schema.listSchema, 'query'), asyncHandler(controller.list));
router.get('/:id', asyncHandler(controller.get));
router.patch('/:id', validate(schema.patchSchema), asyncHandler(controller.patch));
router.patch('/:id/ignore', asyncHandler(controller.ignore));
router.patch('/:id/restore', asyncHandler(controller.restore));

module.exports = router;
