const { GappActiveHistoryUseCases } = require('../application/gapp/active-history/gapp-active-history.use-cases');
const { MysqlActiveHistoryRepository } = require('../infrastructure/gapp/mysql-active-history.repository');
const { MysqlGappUserRepository } = require('../infrastructure/gapp/mysql-gapp-user.repository');
const { respond } = require('../../../utils/respond');

const useCases = new GappActiveHistoryUseCases({
    repository: new MysqlActiveHistoryRepository(),
    userRepository: new MysqlGappUserRepository(),
});

async function list(req, res) {
    const result = await useCases.list(Number(req.params.id), req.query, req.user);
    return respond.ok(res, result);
}

module.exports = { list };
