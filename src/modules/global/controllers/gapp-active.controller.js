const { GappActiveUseCases } = require('../application/gapp/active/gapp-active.use-cases');
const { MysqlActiveRepository } = require('../infrastructure/gapp/mysql-active.repository');
const { MysqlGappUserRepository } = require('../infrastructure/gapp/mysql-gapp-user.repository');
const { MysqlGappInsuranceRepository } = require('../infrastructure/gapp/mysql-gapp-insurance.repository');
const { GappActiveIdentifierUseCases } = require('../application/gapp/active-identifier/gapp-active-identifier.use-cases');
const { MysqlActiveIdentifierRepository } = require('../infrastructure/gapp/mysql-active-identifier.repository');
const { MysqlIdentifierTypeRepository } = require('../infrastructure/gapp/mysql-identifier-type.repository');
const { GappAssetTermUseCases } = require('../application/gapp/asset-term/gapp-asset-term.use-cases');
const { MysqlAssetTermRepository } = require('../infrastructure/gapp/mysql-asset-term.repository');
const { GappAssetTermStorage } = require('../infrastructure/gapp/gapp-asset-term.storage');
const { respond } = require('../../../utils/respond');

const useCases = new GappActiveUseCases({
    repository: new MysqlActiveRepository(),
    userRepository: new MysqlGappUserRepository(),
    insuranceRepository: new MysqlGappInsuranceRepository(),
    identifierUseCases: new GappActiveIdentifierUseCases({
        repository: new MysqlActiveIdentifierRepository(),
        userRepository: new MysqlGappUserRepository(),
        typeRepository: new MysqlIdentifierTypeRepository(),
    }),
    termUseCases: new GappAssetTermUseCases({
        repository: new MysqlAssetTermRepository(),
        storage: new GappAssetTermStorage(),
    }),
});

// 🔹 CREATE ACTIVE (+ vehicle + seguro, atômico; `identifiers` e `assignees` opcionais gravados logo após)
async function createActive(req, res) {
  const result = await useCases.save(req.body, req.user);
  return respond.created(res, result);
}

// 🔹 UPDATE ACTIVE (+ vehicle + seguro, atômico)
async function updateActive(req, res) {
  const result = await useCases.save(req.body, req.user);
  return respond.ok(res, result);
}

// 🔹 LIST ACTIVE (com filtros e paginação, restrito ao work_group_fk do usuário)
async function listActive(req, res) {
  const result = await useCases.list(req.query, req.user);
  return respond.ok(res, result);
}

// 🔹 GET ACTIVE BY ID (com veículo + seguro ativo, restrito ao work_group_fk do usuário)
async function getActiveById(req, res) {
  const result = await useCases.getById(req.params.id, req.user);
  return respond.ok(res, result);
}

module.exports = { createActive, updateActive, listActive, getActiveById };
