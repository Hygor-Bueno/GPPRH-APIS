/**
 * @fileoverview Regras puras da migração TEMPORÁRIA dos B.O.s do legado
 * (`GIPP.gbo`) para `ocpp_police_reports` — sem I/O, testáveis sem banco.
 *
 * Campos do legado são texto livre: "vazio" é qualquer texto sem letra nem
 * dígito ("." / "-"). Loja sai da vítima (CNPJ, nome da filial ou palavra-chave
 * de loja contidos no texto) e, se a vítima não resolver, do local (`gbo.local`,
 * onde às vezes está só o endereço da loja); natureza, da equivalência por texto ou das palavras-chave;
 * representante, de CPF ou nome (resolvido no caso de uso, que consulta o
 * Protheus). Tudo que não resolve vai para revisão.
 *
 * @module modules/global/domain/ocpp/migration/police-report-migration.rules
 */

const { normalize, storeKey, parseSheetDate } = require('./occurrence-migration.rules');

const ReportIssue = Object.freeze({
    NumberEmpty: 'NUMBER_EMPTY',
    DateInvalid: 'DATE_INVALID',
    BranchUnmapped: 'BRANCH_UNMAPPED',
    BranchAmbiguous: 'BRANCH_AMBIGUOUS',
    NatureUnmapped: 'NATURE_UNMAPPED',
    NatureAmbiguous: 'NATURE_AMBIGUOUS',
    RepresentativeUnresolved: 'REPRESENTATIVE_UNRESOLVED',
    PdfMissing: 'PDF_MISSING',
    MigrationFailed: 'MIGRATION_FAILED',
});

/** Texto sem letra nem dígito ("." / "-" / "") conta como vazio. */
function isBlank(value) {
    return !/[\p{L}\p{N}]/u.test(String(value ?? ''));
}

const digitsOnly = (value) => String(value ?? '').replace(/\D/g, '');

/** CNPJ com 14 dígitos (com ou sem pontuação) dentro do texto. */
function extractCnpjs(text) {
    const found = String(text ?? '').match(/\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}/g) ?? [];
    return [...new Set(found.map(digitsOnly).filter((d) => d.length === 14))];
}

function cpfCheck(digits, length) {
    const sum = digits.slice(0, length).split('').reduce((acc, d, i) => acc + Number(d) * (length + 1 - i), 0);
    const rest = (sum * 10) % 11;
    return rest === 10 ? 0 : rest;
}

/** CPF válido (dígitos verificadores) — 11 iguais não vale. */
function isValidCpf(value) {
    const d = digitsOnly(value);
    if (d.length !== 11 || /^(\d)\1{10}$/.test(d)) return false;
    return cpfCheck(d, 9) === Number(d[9]) && cpfCheck(d, 10) === Number(d[10]);
}

/** CPFs válidos no texto (com ou sem pontuação). RG, telefone etc. não passam no dígito. */
function extractCpfs(text) {
    const found = String(text ?? '').match(/\d{3}\.?\d{3}\.?\d{3}-?\d{2}/g) ?? [];
    return [...new Set(found.map(digitsOnly).filter(isValidCpf))];
}

/** Nome do representante: o texto sem números, documentos e rótulos ("RG", "CPF", "Sr."). */
function nameFromText(text) {
    const name = normalize(String(text ?? '').replace(/[\d./-]+/g, ' '))
        .replace(/\b(rg|cpf|re|mat|matricula|sr|sra|dr|dra|n|no)\b\.?/g, ' ')
        .replace(/[^a-z\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    return name.split(' ').length >= 2 ? name : '';
}

const wordIn = (needle, haystack) => new RegExp(`(^|\\s)${needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\s|$)`).test(haystack);

const haystackOf = (text) => ` ${normalize(text).replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim()} `;

/**
 * Palavras-chave cadastradas encontradas no texto (sem acento, caixa nem
 * pontuação: "Av. Exemplo, 456" acha "AV EXEMPLO 456"). Quando acham destinos
 * diferentes, vence a MAIS ESPECÍFICA — a mais longa; uma palavra contida em
 * outra que também bateu ("roubo" dentro de "tentativa de roubo") sai da
 * disputa. Empate entre destinos diferentes → ambígua.
 * @param {string} text
 * @param {Array<{keyword: string, target: string|number}>} keywords
 * @returns {?{ target?: string, ambiguous?: true }} `null` se nenhuma bateu
 */
function matchKeywords(text, keywords) {
    const haystack = haystackOf(text);
    const hits = keywords
        .map((k) => ({ needle: haystackOf(k.keyword).trim(), target: String(k.target) }))
        .filter((k) => k.needle.length >= 3 && haystack.includes(k.needle));
    if (hits.length === 0) return null;
    const specific = hits.filter((h) => !hits.some((o) => o.needle !== h.needle && o.needle.includes(h.needle)));
    const longest = Math.max(...specific.map((h) => h.needle.length));
    const targets = new Set(specific.filter((h) => h.needle.length === longest).map((h) => h.target));
    const all = new Set(specific.map((h) => h.target));
    if (all.size === 1) return { target: [...all][0] };
    return targets.size === 1 ? { target: [...targets][0] } : { ambiguous: true };
}

const byCnpj = (text, branches) => {
    const cnpjs = extractCnpjs(text);
    return [...new Set(branches.filter((b) => b.cnpj && cnpjs.includes(digitsOnly(b.cnpj))).map((b) => b.code))];
};

const byBranchName = (text, branches) => {
    const haystack = haystackOf(text);
    return [...new Set(branches.filter((b) => storeKey(b.description) && wordIn(storeKey(b.description), haystack.trim())).map((b) => b.code))];
};

/** Uma lista de códigos vira resultado: um → loja; vários → ambígua; nenhum → `null`. */
const fromCodes = (codes) => (codes.length === 1 ? { code: codes[0] } : codes.length ? { ambiguous: true } : null);
const fromKeyword = (hit) => (hit ? (hit.target ? { code: hit.target } : { ambiguous: true }) : null);

/**
 * Loja em um ou mais textos (vítima, local), do critério mais forte ao mais
 * fraco, cada critério passando por TODOS os textos antes do próximo:
 * 1. CNPJ de uma filial; 2. palavra-chave de loja (regra sua vence a busca
 * automática); 3. nome de UMA filial contido no texto. Critério ambíguo não
 * para a busca — passa ao próximo; se nenhum resolver, a linha fica ambígua.
 * @param {string|string[]} texts
 * @param {Array<{code: string, description: string, cnpj?: string}>} branches
 * @param {Array<{keyword: string, code: string}>} [keywords]
 * @returns {{ code?: string, issue?: string }}
 */
function matchBranchInText(texts, branches, keywords = []) {
    const list = [].concat(texts).filter((t) => !isBlank(t));
    const rules = keywords.map((k) => ({ keyword: k.keyword, target: k.code }));
    const steps = [
        ...list.map((t) => () => fromCodes(byCnpj(t, branches))),
        ...list.map((t) => () => fromKeyword(matchKeywords(t, rules))),
        ...list.map((t) => () => fromCodes(byBranchName(t, branches))),
    ];
    let ambiguous = false;
    for (const step of steps) {
        const result = step();
        if (result?.code) return { code: result.code };
        if (result?.ambiguous) ambiguous = true;
    }
    return { issue: ambiguous ? ReportIssue.BranchAmbiguous : ReportIssue.BranchUnmapped };
}

/**
 * Natureza: título igual (normalizado) → senão palavras-chave (`matchKeywords`:
 * várias para a mesma natureza resolvem; para naturezas diferentes vence a
 * mais específica; empate é ambígua).
 * @param {string} text
 * @param {Array<{id: number, title: string}>} natures
 * @param {Array<{keyword: string, natureId: number}>} keywords
 * @returns {{ id?: number, issue?: string }}
 */
function matchNatureInText(text, natures, keywords) {
    if (isBlank(text)) return { issue: ReportIssue.NatureUnmapped };
    const key = normalize(text);
    const exact = natures.filter((n) => normalize(n.title) === key);
    if (exact.length === 1) return { id: exact[0].id };
    const hit = matchKeywords(text, keywords.map((k) => ({ keyword: k.keyword, target: k.natureId })));
    if (hit?.target) return { id: Number(hit.target) };
    return { issue: hit?.ambiguous ? ReportIssue.NatureAmbiguous : ReportIssue.NatureUnmapped };
}

/**
 * Resolve o que não depende do Protheus por linha (o representante vem
 * pronto do caso de uso). Correção da linha e equivalência manual vencem.
 * @param {object} row - linha da staging
 * @param {{ branches, natures, keywords, branchKeywords, maps: {victim: Map, nature: Map}, now: Date }} ctx
 */
function resolveReport(row, ctx) {
    const issues = [];
    const rawNumber = row.override_number ?? row.raw_number;
    const number = isBlank(rawNumber) ? null : String(rawNumber).trim().slice(0, 50);
    if (!number) issues.push(ReportIssue.NumberEmpty);
    const rawDate = row.override_date ?? row.raw_date;
    const date = parseSheetDate(String(rawDate ?? '').trim().slice(0, 10)) ?? parseSheetDate(rawDate);
    if (!date || date > localToday(ctx.now)) issues.push(ReportIssue.DateInvalid);

    const branch = row.override_branch_code ? { code: row.override_branch_code } : resolveStore(row, ctx);
    if (branch.issue) issues.push(branch.issue);
    const nature = row.override_nature_id ? { id: Number(row.override_nature_id) } : resolveNatureText(row.raw_nature, ctx);
    if (nature.issue) issues.push(nature.issue);
    if (!row.representative_mat) issues.push(ReportIssue.RepresentativeUnresolved);
    if (!row.file_id_fk) issues.push(ReportIssue.PdfMissing);

    return {
        resolved: { report_number: number, report_date: date, branch_code: branch.code ?? null, nature_id_fk: nature.id ?? null },
        issues,
    };
}

/**
 * Loja: equivalência da vítima → `matchBranchInText` na vítima e no local
 * juntos (o local cobre a vítima sem o nome da loja: às vezes só tem o endereço).
 */
function resolveStore(row, ctx) {
    const mapped = ctx.maps.victim.get(victimKey(row.raw_victim));
    if (mapped) return { code: mapped };
    return matchBranchInText([row.raw_victim, row.raw_location], ctx.branches, ctx.branchKeywords ?? []);
}

function resolveNatureText(raw, ctx) {
    const mapped = ctx.maps.nature.get(normalize(raw));
    return mapped ? { id: Number(mapped) } : matchNatureInText(raw, ctx.natures, ctx.keywords);
}

/** Chave da equivalência da vítima: o texto inteiro normalizado (não só o nome de loja). */
function victimKey(raw) {
    return isBlank(raw) ? '' : normalize(raw);
}

const pad = (n) => String(n).padStart(2, '0');
function localToday(now) {
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/**
 * Código do B.O. pelo nome do PDF: dígitos antes do primeiro hífen.
 * "12 - Boletim de Ocorrencia.pdf" → 12. Sem número na frente → `null`.
 */
function codeFromFileName(name) {
    const m = String(name ?? '').trim().match(/^0*(\d+)\s*[-–—_]/);
    return m ? Number(m[1]) : null;
}

module.exports = {
    ReportIssue,
    isBlank,
    extractCnpjs,
    extractCpfs,
    isValidCpf,
    nameFromText,
    matchBranchInText,
    matchNatureInText,
    matchKeywords,
    resolveReport,
    victimKey,
    codeFromFileName,
};
