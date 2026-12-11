/**
 * @fileoverview Regras puras da migração TEMPORÁRIA dos B.O.s do legado
 * (`GIPP.gbo`) para `ocpp_police_reports` — sem I/O, testáveis sem banco.
 *
 * Campos do legado são texto livre: "vazio" é qualquer texto sem letra nem
 * dígito ("." / "-"). Loja sai da vítima (CNPJ ou nome da filial contido no
 * texto); natureza, da equivalência por texto ou das palavras-chave;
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

/**
 * Loja pela vítima: CNPJ igual ao de UMA filial; senão o nome de UMA filial
 * ("interlagos", "campo limpo") contido no texto como palavras inteiras.
 * @param {string} text - vítima do legado
 * @param {Array<{code: string, description: string, cnpj?: string}>} branches
 * @returns {{ code?: string, issue?: string }}
 */
function matchBranchInText(text, branches) {
    if (isBlank(text)) return { issue: ReportIssue.BranchUnmapped };
    const cnpjs = extractCnpjs(text);
    const byCnpj = branches.filter((b) => b.cnpj && cnpjs.includes(digitsOnly(b.cnpj)));
    if (byCnpj.length === 1) return { code: byCnpj[0].code };
    const haystack = normalize(text).replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ');
    const found = branches.filter((b) => {
        const key = storeKey(b.description);
        return key && wordIn(key, haystack);
    });
    if (found.length === 1) return { code: found[0].code };
    return { issue: found.length ? ReportIssue.BranchAmbiguous : ReportIssue.BranchUnmapped };
}

/**
 * Natureza: título igual (normalizado) → senão palavras-chave. Várias
 * palavras que levam à MESMA natureza resolvem; a naturezas diferentes, é
 * ambígua.
 * @param {string} text
 * @param {Array<{id: number, title: string}>} natures
 * @param {Array<{keyword: string, natureId: number}>} keywords - já normalizadas
 * @returns {{ id?: number, issue?: string }}
 */
function matchNatureInText(text, natures, keywords) {
    if (isBlank(text)) return { issue: ReportIssue.NatureUnmapped };
    const key = normalize(text);
    const exact = natures.filter((n) => normalize(n.title) === key);
    if (exact.length === 1) return { id: exact[0].id };
    const haystack = key.replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ');
    const targets = new Set(keywords.filter((k) => k.keyword && haystack.includes(k.keyword)).map((k) => Number(k.natureId)));
    if (targets.size === 1) return { id: [...targets][0] };
    return { issue: targets.size ? ReportIssue.NatureAmbiguous : ReportIssue.NatureUnmapped };
}

/**
 * Resolve o que não depende do Protheus por linha (o representante vem
 * pronto do caso de uso). Correção da linha e equivalência manual vencem.
 * @param {object} row - linha da staging
 * @param {{ branches, natures, keywords, maps: {victim: Map, nature: Map}, now: Date }} ctx
 */
function resolveReport(row, ctx) {
    const issues = [];
    const rawNumber = row.override_number ?? row.raw_number;
    const number = isBlank(rawNumber) ? null : String(rawNumber).trim().slice(0, 50);
    if (!number) issues.push(ReportIssue.NumberEmpty);
    const rawDate = row.override_date ?? row.raw_date;
    const date = parseSheetDate(String(rawDate ?? '').trim().slice(0, 10)) ?? parseSheetDate(rawDate);
    if (!date || date > localToday(ctx.now)) issues.push(ReportIssue.DateInvalid);

    const branch = row.override_branch_code ? { code: row.override_branch_code } : resolveVictim(row.raw_victim, ctx);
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

function resolveVictim(raw, ctx) {
    const mapped = ctx.maps.victim.get(victimKey(raw));
    return mapped ? { code: mapped } : matchBranchInText(raw, ctx.branches);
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
    resolveReport,
    victimKey,
    codeFromFileName,
};
