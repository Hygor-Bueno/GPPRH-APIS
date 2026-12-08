'use strict';

/**
 * @fileoverview Formatação de números e nomes do relatório de Lucratividade,
 * idêntica à do Python (`motor/textos.py`): `pp`, `pct`, `pct_trunc`, `rs`,
 * `rs_mil`, `nc`, `titulo_dep`...
 *
 * O arredondamento imita o `format()` do Python: usa o valor decimal EXATO do
 * double e, só no empate exato, arredonda para o par (2,5 → "2"; 0,125 →
 * "0,12"). O `toFixed` do JS arredondaria esses empates para cima.
 *
 * @module modules/global/domain/acpp/report/report-format
 */

const MINUS = '−';

/** Incrementa uma string de dígitos ("0999" → "1000"). */
function _incDigits(s) {
    const a = s.split('');
    for (let i = a.length - 1; i >= 0; i--) {
        if (a[i] === '9') { a[i] = '0'; continue; }
        a[i] = String(Number(a[i]) + 1);
        return a.join('');
    }
    return `1${a.join('')}`;
}

/**
 * `format(x, '.{d}f')` do Python (ponto decimal, sinal só se negativo — inclusive −0).
 * @param {number} x
 * @param {number} d
 */
function fixed(x, d) {
    if (Number.isNaN(x)) return 'nan';
    if (!Number.isFinite(x)) return x > 0 ? 'inf' : '-inf';
    const neg = x < 0 || Object.is(x, -0);
    const full = Math.abs(x).toFixed(100);
    const [ip, fp] = full.split('.');
    const keep = fp.slice(0, d);
    const rest = fp.slice(d);
    let digits = ip + keep;
    const first = rest[0];
    const tail = rest.slice(1);
    const isTie = first === '5' && /^0*$/.test(tail);
    const lastKept = Number(digits[digits.length - 1]);
    if (first > '5' || (first === '5' && !isTie) || (isTie && lastKept % 2 === 1)) digits = _incDigits(digits);
    const intLen = digits.length - d;
    const out = d ? `${digits.slice(0, intLen)}.${digits.slice(intLen)}` : digits;
    return (neg ? '-' : '') + out;
}

/** `round(x)` do Python (empate para o par), como número. */
function pyRound(x) {
    return Number(fixed(x, 0));
}

/** Separador de milhar com vírgula na parte inteira de uma string `fixed` ("1234.5" → "1,234.5"). */
function _thousands(s) {
    const [i, f] = s.split('.');
    const sign = i.startsWith('-') ? '-' : '';
    const body = (sign ? i.slice(1) : i).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return sign + body + (f !== undefined ? `.${f}` : '');
}

/** Padrão brasileiro: vírgula decimal e ponto de milhar ("1,234.5" → "1.234,5"). */
const _br = s => s.replace(/,/g, 'X').replace(/\./g, ',').replace(/X/g, '.');

/** Fração → pontos percentuais com vírgula: 0.0101 → "+1,01". */
function pp(x, d = 2, sign = true) {
    let s = fixed(x * 100, d);
    if (sign && !s.startsWith('-')) s = `+${s}`;
    return s.replace('.', ',').replace('-', MINUS);
}

/** 0.3445 → "34,45%". */
function pct(x, d = 2) {
    if (x === null || x === undefined || Number.isNaN(x)) return '—';
    return `${fixed(x * 100, d).replace('.', ',').replace('-', MINUS)}%`;
}

/** Como o Consinco exibe a lucratividade: trunca na 2ª casa. */
function pctTrunc(x) {
    return `${fixed(Math.floor(x * 10000 + 1e-9) / 100, 2).replace('.', ',')}%`;
}

/** "R$ 1.234" / "−R$ 1.234,56". */
function rs(x, d = 0) {
    return (x < 0 ? `${MINUS}R$ ` : 'R$ ') + _br(_thousands(fixed(Math.abs(x), d)));
}

/** "R$ 1,23 mi" / "R$ 22,4 mil" / "R$ 950". */
function rsMil(x) {
    const v = Math.abs(x);
    let s;
    if (v >= 1e6) s = `${fixed(v / 1e6, 2).replace('.', ',')} mi`;
    else if (v >= 1e3) s = `${fixed(v / 1e3, 1).replace('.', ',')} mil`;
    else s = fixed(v, 0);
    return (x < 0 ? `${MINUS}R$ ` : 'R$ ') + s;
}

/** Variação relativa (b ÷ a − 1); 0 se `a` é zero. */
function varPct(a, b) {
    return Math.abs(a) > 0.005 ? b / a - 1 : 0;
}

/** "a", "a e b", "a, b e c". */
function joinList(names) {
    const n = names.filter(Boolean);
    if (!n.length) return '';
    if (n.length === 1) return n[0];
    return `${n.slice(0, -1).join(', ')} e ${n[n.length - 1]}`;
}

/** `str.title()` do Python (não colapsa espaços). */
function pyTitle(s) {
    return String(s ?? '').toLowerCase().replace(/(^|[^\p{L}])(\p{L})/gu, (m, sep, ch) => sep + ch.toUpperCase());
}

/** Nome de categoria: "MERCEARIA - DOCE" → "Mercearia – Doce". */
function titleDep(n) {
    return pyTitle(n).replace(/ - /g, ' – ');
}

/** Nome do produto + PLU: "Carne Bov Acem Kg (PLU 1234)". */
function nc(name, code) {
    const c = Number(code);
    return Number.isFinite(c) && code !== null && code !== undefined ? `${pyTitle(name)} (PLU ${Math.trunc(c)})` : pyTitle(name);
}

/** "1 item" / "1.234 itens". */
function qtyItems(n) {
    return n === 1 ? '1 item' : `${_br(_thousands(String(n)))} itens`;
}

/**
 * "tirou 0,09 p.p. da lucratividade (≈ R$ 79 a menos de lucro)" — sem sinal; o verbo diz a direção.
 * @param {number} v - efeito (fração)
 * @param {number} V1R - venda da operação recorrente no período 2
 */
function effectText(v, V1R, short = false, plural = false) {
    const n = pp(Math.abs(v), 2, false);
    if (Math.abs(v) < 0.00005) return 'praticamente não mexeu na lucratividade';
    const verb = v >= 0 ? (plural ? 'somaram' : 'somou') : (plural ? 'tiraram' : 'tirou');
    const target = v >= 0 ? 'à lucratividade' : 'da lucratividade';
    const txt = `${verb} ${n} p.p. ${target}`;
    return short ? txt : `${txt} (≈ ${rsMil(Math.abs(v) * V1R)} ${v >= 0 ? 'a mais' : 'a menos'} de lucro)`;
}

/** Variação em R$ com sinal: "+R$ 22,4 mil" / "−R$ 1,2 mil". */
function deltaMoney(a, b) {
    const d = b - a;
    return (d >= 0 ? '+' : MINUS) + rsMil(Math.abs(d));
}

/** Variação percentual entre dois valores: "+12,3%"; "—" se `a` é zero. */
function deltaPct(a, b) {
    if (Math.abs(a) < 0.005) return '—';
    let s = fixed((b / a - 1) * 100, 1);
    if (!s.startsWith('-')) s = `+${s}`;
    return `${s.replace('.', ',').replace('-', MINUS)}%`;
}

/** Variação em pontos percentuais entre duas frações: "+0,15 p.p.". */
function deltaPp(a, b, d = 2) {
    return `${pp(b - a, d)} p.p.`;
}

/** Variação inteira em %: "+12%", "0%". */
function deltaUnit(x) {
    const v = pyRound(x * 100);
    return v === 0 ? '0%' : `${v > 0 ? '+' : MINUS}${Math.abs(v)}%`;
}

module.exports = {
    MINUS,
    fixed,
    pyRound,
    pp,
    pct,
    pctTrunc,
    rs,
    rsMil,
    varPct,
    joinList,
    pyTitle,
    titleDep,
    nc,
    qtyItems,
    effectText,
    deltaMoney,
    deltaPct,
    deltaPp,
    deltaUnit,
};
