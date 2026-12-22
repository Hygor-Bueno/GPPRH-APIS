/**
 * `canAny`/`canAll` com listas grandes (GIPP-001). O middleware não mudou; o
 * que estes testes fixam é que a posição do código na lista não importa
 * (RN03): `SYSTEM_OWNER` por último numa lista de 102 continua dando bypass,
 * e quem não o tem recebe o 403 de sempre (RN15).
 */

const { canAny, canAll } = require('../permission.middleware');

const FORBIDDEN = { error: true, message: 'Você não tem permissão para acessar este recurso.' };

/** 101 códigos (1.984 bytes, como o U-102 da spec), todos antes de `SYSTEM_OWNER` na ordem alfabética. */
const CODES_101 = Array.from({ length: 101 }, (_, i) => `P${String(i).padStart(3, '0')}_`.padEnd(18, 'X'));

function run(middleware, permissions) {
    const req = { user: { id: 111, permissions } };
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
    const next = jest.fn();
    middleware(req, res, next);
    return { res, next };
}

describe('permission.middleware com listas grandes', () => {
    const owner = [...CODES_101, 'SYSTEM_OWNER'];

    it('canAny: SYSTEM_OWNER como último de 102 dá bypass (CA09)', () => {
        const { next, res } = run(canAny('MAIL_MANAGE'), owner);
        expect(next).toHaveBeenCalled();
        expect(res.status).not.toHaveBeenCalled();
    });

    it('canAll: SYSTEM_OWNER como último de 102 dá bypass', () => {
        const { next } = run(canAll(['MAIL_MANAGE', 'GTPP_MANAGE']), owner);
        expect(next).toHaveBeenCalled();
    });

    it('canAny: sem SYSTEM_OWNER e sem a permissão, 403 com a mensagem padrão (CA10, RN15)', () => {
        const { next, res } = run(canAny('MAIL_MANAGE'), CODES_101);
        expect(next).not.toHaveBeenCalled();
        expect(res.status).toHaveBeenCalledWith(403);
        expect(res.json).toHaveBeenCalledWith(FORBIDDEN);
    });

    it('canAny: o último código de uma lista de 101 vale', () => {
        const { next } = run(canAny(CODES_101[100]), CODES_101);
        expect(next).toHaveBeenCalled();
    });

    it('canAll: falta um, 403', () => {
        const { res } = run(canAll([CODES_101[0], 'MAIL_MANAGE']), CODES_101);
        expect(res.status).toHaveBeenCalledWith(403);
        expect(res.json).toHaveBeenCalledWith(FORBIDDEN);
    });

    it('lista vazia (papel sem permissão, CA06): 403', () => {
        const { res } = run(canAny('MAIL_SEND'), []);
        expect(res.status).toHaveBeenCalledWith(403);
    });
});
