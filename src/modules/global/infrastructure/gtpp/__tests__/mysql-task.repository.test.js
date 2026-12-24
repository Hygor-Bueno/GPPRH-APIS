/**
 * @fileoverview Testes do adapter MySQL de tarefas — detalhe (getTaskById).
 */

jest.mock('../../../../../config/mysql', () => ({ poolGlobal: { execute: jest.fn() } }));

const { poolGlobal } = require('../../../../../config/mysql');
const { MysqlTaskRepository } = require('../mysql-task.repository');
const { SQL_GET_TASK_DETAIL } = require('../../../repositories/mysql/gtpp-task.queries');

const ROW = {
    id: 10, description: 'Teste programada', full_description: null, state_id: 1,
    user_id: 7, priority: null, initial_date: '2026-12-24', final_date: '2026-12-31',
};

function mockDetail(taskRows) {
    poolGlobal.execute.mockImplementation(async (sql) => [sql === SQL_GET_TASK_DETAIL ? taskRows : []]);
}

describe('MysqlTaskRepository.findTaskDetail', () => {
    // Quem abre a tarefa pelo sino só tem o id: sem estes campos o modal
    // mostrava "Tarefa sem nome" até ser reaberto pelo quadro.
    it('devolve título, datas, criador e prioridade, além do estado', async () => {
        mockDetail([ROW]);
        const detail = await new MysqlTaskRepository().findTaskDetail(10);
        expect(detail).toMatchObject({ ...ROW, priority: 0 });
    });

    it('seleciona no banco todas as colunas que devolve', () => {
        for (const column of Object.keys(ROW)) {
            expect(SQL_GET_TASK_DETAIL).toMatch(new RegExp(`\\b${column}\\b`));
        }
    });

    it('devolve null quando a tarefa não existe', async () => {
        mockDetail([]);
        expect(await new MysqlTaskRepository().findTaskDetail(99)).toBeNull();
    });
});
