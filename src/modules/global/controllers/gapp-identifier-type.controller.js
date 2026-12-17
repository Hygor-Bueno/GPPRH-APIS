const { GappIdentifierTypeUseCases } = require('../application/gapp/identifier-type/gapp-identifier-type.use-cases');
const { MysqlIdentifierTypeRepository } = require('../infrastructure/gapp/mysql-identifier-type.repository');
const { respond } = require('../../../utils/respond');

const useCases = new GappIdentifierTypeUseCases({ repository: new MysqlIdentifierTypeRepository() });

/** GET /gapp/identifier-type?status=0|1 */
async function listIdentifierTypes(req, res) {
    return respond.ok(res, await useCases.list(req.query));
}

/** POST /gapp/settings/identifier-type — Body: { type_code, description, status_type? } */
async function createIdentifierType(req, res) {
    return respond.created(res, await useCases.create(req.body));
}

/** PUT /gapp/settings/identifier-type/:code — Body: { description?, status_type? } */
async function updateIdentifierType(req, res) {
    return respond.ok(res, await useCases.update(req.params.code, req.body));
}

module.exports = { listIdentifierTypes, createIdentifierType, updateIdentifierType };
