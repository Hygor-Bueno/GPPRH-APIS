/**
 * Texto das listas da Gestão de Acessos (GIPP-001). O formato é o de antes
 * (vírgula, `null` quando vazio), que o front parte com `split(',')`; o que
 * muda é que não há mais corte em 1.024 bytes. Inclui a trava de dono sobre
 * esse texto: `isOwner` do alvo com `SYSTEM_OWNER` no fim de uma lista longa.
 */

const { listAsText, groupAsText, attachListText } = require('../access-list.rules');
const { isOwner, assertCanManageUser } = require('../access-request.rules');

/** `count` códigos distintos que, separados por vírgula, somam `joinedBytes`. */
function catalogLikeCodes(count = 112, joinedBytes = 2168) {
    const codeBytes = joinedBytes - (count - 1);
    const base = Math.floor(codeBytes / count);
    const extra = codeBytes % count;
    return Array.from({ length: count }, (_, i) => {
        const length = base + (i < extra ? 1 : 0);
        return `P${String(i).padStart(3, '0')}_`.padEnd(length, 'X');
    });
}

describe('access-list.rules', () => {
    describe('listAsText', () => {
        it('junta com vírgula', () => {
            expect(listAsText(['A', 'B'])).toBe('A,B');
        });

        it('vazio vira null, como o GROUP_CONCAT', () => {
            expect(listAsText([])).toBeNull();
        });

        it('101 códigos (1.984 bytes) saem completos', () => {
            const codes = catalogLikeCodes(101, 1984);
            const text = listAsText(codes);
            expect(text).toHaveLength(1984);
            expect(text.split(',')).toEqual(codes);
        });
    });

    describe('groupAsText', () => {
        it('agrupa por chave numérica, na ordem em que chega', () => {
            const texts = groupAsText([
                { role_id: 2, code: 'A' },
                { role_id: 1, code: 'C' },
                { role_id: 2, code: 'B' },
                { role_id: '1', code: 'D' },
            ], 'role_id', 'code');

            expect(texts.get(1)).toBe('C,D');
            expect(texts.get(2)).toBe('A,B');
        });

        it('não repete valor na mesma chave', () => {
            const texts = groupAsText([{ user_id: 7, name: 'TI' }, { user_id: 7, name: 'TI' }], 'user_id', 'name');
            expect(texts.get(7)).toBe('TI');
        });

        it('papel com mais de 1.024 bytes de permissões sai inteiro (CA29)', () => {
            const codes = catalogLikeCodes();
            const texts = groupAsText(codes.map(code => ({ role_id: 5, code })), 'role_id', 'code');
            expect(texts.get(5)).toHaveLength(2168);
        });
    });

    describe('attachListText', () => {
        it('preenche pelo id e põe null em quem não tem par', () => {
            const rows = [{ id: 1, name: 'ADMIN' }, { id: 2, name: 'VAZIO' }];
            const texts = new Map([[1, 'A,B']]);

            expect(attachListText(rows, texts, 'permissions')).toEqual([
                { id: 1, name: 'ADMIN', permissions: 'A,B' },
                { id: 2, name: 'VAZIO', permissions: null },
            ]);
        });

        it('não altera as linhas recebidas', () => {
            const rows = [{ id: 1 }];
            attachListText(rows, new Map([[1, 'A']]), 'roles');
            expect(rows[0]).toEqual({ id: 1 });
        });
    });

    describe('trava de dono sobre o texto completo (RN10, CA11)', () => {
        const ownerText = listAsText([...catalogLikeCodes(101, 1984), 'SYSTEM_OWNER']);

        it('isOwner reconhece SYSTEM_OWNER como último de 102 códigos', () => {
            expect(ownerText.length).toBeGreaterThan(1024);
            expect(isOwner({ permissions: ownerText })).toBe(true);
        });

        it('ator sem dono não altera a conta do alvo dono: ACCESS_TARGET_IS_OWNER', () => {
            const target = { id: 111, permissions: ownerText };
            const actor = { id: 9, permissions: ['ACCESS_MANAGE'] };

            expect(() => assertCanManageUser(target, actor)).toThrow(expect.objectContaining({
                statusCode: 403,
                code: 'ACCESS_TARGET_IS_OWNER',
            }));
        });

        it('contraprova: outro dono altera', () => {
            const target = { id: 111, permissions: ownerText };
            const actor = { id: 9, permissions: ['SYSTEM_OWNER'] };
            expect(() => assertCanManageUser(target, actor)).not.toThrow();
        });

        it('o texto cortado de antes não reconhecia o dono (o defeito)', () => {
            expect(isOwner({ permissions: ownerText.slice(0, 1024) })).toBe(false);
        });
    });
});
