'use strict';

const { marksToHtml, parseMarks } = require('../marks');

describe('marks (formatação do chat e dos comentários)', () => {
    it('desenha negrito, itálico, riscado e código', () => {
        expect(marksToHtml('oi *forte* _leve_ ~não~ `cru`')).toBe('<div>oi <b>forte</b> <i>leve</i> <s>não</s> <code>cru</code></div>');
    });

    it('marca só na borda de palavra e sem espaço por dentro', () => {
        expect(marksToHtml('snake_case_x 2*3*4 a~b~c')).toBe('<div>snake_case_x 2*3*4 a~b~c</div>');
        expect(marksToHtml('a * oi * b')).toBe('<div>a * oi * b</div>');
        expect(marksToHtml('**duplo**')).toBe('<div>**duplo**</div>');
    });

    it('escapa o texto: HTML do usuário nunca vira marcação', () => {
        expect(marksToHtml('<img src=x onerror=alert(1)> *<b>*')).toBe('<div>&lt;img src=x onerror=alert(1)&gt; <b>&lt;b&gt;</b></div>');
    });

    it('link só http/https; javascript: fica como texto', () => {
        expect(marksToHtml('[site](https://a.com/x?y=1&z=2)')).toBe('<div><a href="https://a.com/x?y=1&amp;z=2">site</a></div>');
        expect(marksToHtml('[mau](javascript:alert(1))')).toBe('<div>[mau](javascript:alert(1))</div>');
        expect(marksToHtml('veja https://a.com/a_b.')).toBe('<div>veja <a href="https://a.com/a_b">https://a.com/a_b</a>.</div>');
    });

    it('listas, numerada, citação e linha em branco', () => {
        expect(marksToHtml('Itens:\n- um\n- *dois*\n\n3. três\n4. quatro\n> citado')).toBe(
            '<div>Itens:</div><ul><li>um</li><li><b>dois</b></li></ul><br><ol start="3"><li>três</li><li>quatro</li></ol><blockquote>citado</blockquote>',
        );
    });

    it('texto vazio ou nulo não quebra', () => {
        expect(marksToHtml('')).toBe('');
        expect(parseMarks(null)).toEqual([]);
    });
});
