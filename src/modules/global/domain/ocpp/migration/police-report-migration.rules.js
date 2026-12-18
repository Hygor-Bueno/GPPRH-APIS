/**
 * @fileoverview Regras puras da migração TEMPORÁRIA dos B.O.s do legado
 * (`GIPP.gbo`) para `ocpp_police_reports` — sem I/O, testáveis sem banco.
 *
 * Campos do legado são texto livre: "vazio" é qualquer texto sem letra nem
 * dígito ("." / "-"). Loja sai da vítima (CNPJ, nome da filial ou palavra-chave
 * de loja contidos no texto) e, se a vítima não resolver, do local (`gbo.local`,
 * onde às vezes está só o endereço da loja); natureza, da equivalência por texto ou das palavras-chave;
 * representante, de CPF ou nome (resolvido no caso de uso, que consulta o
 * Protheus e o cadastro do GIPP antigo). Tudo que não resolve vai para revisão.
 *
 * @module modules/global/domain/ocpp/migration/police-report-migration.rules
 */

const crypto = require('crypto');
const { storeKey, parseSheetDate } = require('./occurrence-migration.rules');
const { normalize, haystackOf } = require('./text.rules');
const { matchKeywords, isValidKeyword, natureText } = require('./keyword-match.rules');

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

/** "Nome: Fulano  RG: ..." — o nome vai até a quebra de linha ou o próximo rótulo. */
const NAME_LABEL = /nome\s*:\s*([^\n\r]+)/i;
const NEXT_LABEL = /\s+(?:rg|cpf|dt\.?|sexo|nome social|vulgo|m[ãa]e|pai)\b/i;

/**
 * Nome do representante: o texto (ou só o que vem depois de "Nome:") sem
 * números, documentos e rótulos ("RG", "CPF", "Sr.").
 */
function nameFromText(text) {
    const labeled = NAME_LABEL.exec(String(text ?? ''));
    const source = labeled ? labeled[1].split(NEXT_LABEL)[0] : text;
    const name = normalize(String(source ?? '').replace(/[\d./-]+/g, ' '))
        .replace(/\b(rg|cpf|re|mat|matricula|sr|sra|dr|dra|n|no)\b\.?/g, ' ')
        .replace(/[^a-z\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    return name.split(' ').length >= 2 ? name : '';
}

const wordIn = (needle, haystack) => new RegExp(`(^|\\s)${needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\s|$)`).test(haystack);


const byCnpj = (text, branches) => {
    const cnpjs = extractCnpjs(text);
    return [...new Set(branches.filter((b) => b.cnpj && cnpjs.includes(digitsOnly(b.cnpj))).map((b) => b.code))];
};

const byBranchName = (text, branches) => {
    const haystack = haystackOf(text);
    return [...new Set(branches.filter((b) => storeKey(b.description) && wordIn(storeKey(b.description), haystack.trim())).map((b) => b.code))];
};

/** Uma lista de códigos vira resultado: um → loja; vários → ambígua (com os candidatos); nenhum → `null`. */
const fromCodes = (codes) => (codes.length === 1 ? { code: codes[0] } : codes.length ? { ambiguous: true, candidates: codes } : null);
const fromKeyword = (hit) => (hit ? (hit.target ? { code: hit.target } : { ambiguous: true, candidates: hit.candidates }) : null);

/**
 * Loja em um ou mais textos (vítima, local), do critério mais forte ao mais
 * fraco, cada critério passando por TODOS os textos antes do próximo:
 * 1. CNPJ de uma filial; 2. palavra-chave de loja (regra sua vence a busca
 * automática); 3. nome de UMA filial contido no texto. Critério ambíguo não
 * para a busca — passa ao próximo; se nenhum resolver, a linha fica ambígua.
 * @param {string|string[]} texts
 * @param {Array<{code: string, description: string, cnpj?: string}>} branches
 * @param {Array<{keyword: string, code: string}>} [keywords]
 * @returns {{ code?: string, issue?: string, candidates?: string[] }} `candidates` = lojas dos
 *          critérios ambíguos, do mais forte ao mais fraco (sugestões na validação)
 */
function matchBranchInText(texts, branches, keywords = []) {
    const list = [].concat(texts).filter((t) => !isBlank(t));
    const rules = keywords.map((k) => ({ keyword: k.keyword, target: k.code }));
    const steps = [
        ...list.map((t) => () => fromCodes(byCnpj(t, branches))),
        ...list.map((t) => () => fromKeyword(matchKeywords(t, rules, { longestWins: true }))),
        ...list.map((t) => () => fromCodes(byBranchName(t, branches))),
    ];
    const candidates = new Set();
    for (const step of steps) {
        const result = step();
        if (result?.code) return { code: result.code };
        (result?.candidates ?? []).forEach((c) => candidates.add(String(c)));
    }
    if (candidates.size === 0) return { issue: ReportIssue.BranchUnmapped };
    return { issue: ReportIssue.BranchAmbiguous, candidates: [...candidates] };
}

/**
 * Nome como chave de comparação: sem acento, caixa nem pontuação. Na lista de
 * gestores precisa de nome e sobrenome (um nome solto acharia gente demais).
 * @returns {string} '' se tiver menos de duas palavras
 */
function managerKey(name) {
    const key = haystackOf(String(name ?? '').replace(/\+/g, ' ')).trim();
    return key.split(' ').filter(Boolean).length >= 2 ? key : '';
}

/**
 * Representante pela lista de gestores: o primeiro texto (representante,
 * depois vítima) em que aparece um nome da lista decide. Nomes de pessoas
 * diferentes no mesmo texto → nenhum (fica para escolher, não chuta).
 * @param {string[]} texts
 * @param {Array<{name: string, target: string}>} managers - `target` = `filial|matrícula`
 * @returns {?string} target
 */
function matchManager(texts, managers) {
    const rules = managers.map((m) => ({ keyword: m.name, target: m.target }));
    for (const text of texts) {
        if (isBlank(text)) continue;
        const hit = matchKeywords(text, rules);
        if (hit) return hit.target ?? null;
    }
    return null;
}

/**
 * Natureza: título igual (normalizado) → senão palavras-chave (`matchKeywords`:
 * várias para a mesma natureza resolvem; a mais específica tira a que ela
 * cobre). Sobrando naturezas diferentes (ex.: B.O. com vários crimes), fica
 * para escolha — com as `candidates` achadas, para a tela filtrar a lista.
 * @param {string} text
 * @param {Array<{id: number, title: string}>} natures
 * @param {Array<{keyword: string, natureId: number}>} keywords
 * @returns {{ id?: number, issue?: string, candidates?: number[] }}
 */
function matchNatureInText(text, natures, keywords) {
    if (isBlank(text)) return { issue: ReportIssue.NatureUnmapped };
    const key = normalize(text);
    const exact = natures.filter((n) => normalize(n.title) === key);
    if (exact.length === 1) return { id: exact[0].id };
    const hit = matchKeywords(natureText(text), keywords.map((k) => ({ keyword: k.keyword, target: k.natureId })));
    if (hit?.target) return { id: Number(hit.target) };
    if (hit?.ambiguous) return { issue: ReportIssue.NatureAmbiguous, candidates: hit.candidates.map(Number).sort((a, b) => a - b) };
    return { issue: ReportIssue.NatureUnmapped };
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
    if (!hasRepresentative(row)) issues.push(ReportIssue.RepresentativeUnresolved);
    // "Sem PDF" marcado na revisão: o registro não tem B.O. em arquivo e migra sem.
    if (!row.file_id_fk && !row.without_file) issues.push(ReportIssue.PdfMissing);

    return {
        resolved: {
            report_number: number, report_date: date, branch_code: branch.code ?? null, nature_id_fk: nature.id ?? null,
            nature_candidates: nature.candidates?.length ? nature.candidates.join(',') : null,
            branch_candidates: branch.candidates?.length ? branch.candidates.join(',').slice(0, 255) : null,
        },
        issues,
    };
}

/**
 * Representante resolvido: colaborador do Protheus, só no GIPP antigo
 * (`legacy` com o código do cadastro antigo) ou marcado como "não encontrado"
 * (migra sem representante; informa-se depois no B.O.).
 */
function hasRepresentative(row) {
    if (row.representative_mat) return true;
    if (row.representative_source === 'legacy') return Boolean(row.representative_legacy_code);
    return row.representative_source === 'not_found';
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
    const mapped = ctx.maps.nature.get(natureKey(raw));
    return mapped ? { id: Number(mapped) } : matchNatureInText(raw, ctx.natures, ctx.keywords);
}

/** Cabe em `ocpp_migration_map.source_key` (VARCHAR 255). */
const MAP_KEY_MAX = 255;

/**
 * Chave de equivalência: o texto inteiro normalizado. Texto maior que a
 * coluna vira começo + hash do texto todo — dois textos que só diferem no
 * fim não dividem a mesma equivalência. Idempotente (chave → mesma chave).
 */
function mapKey(raw) {
    const key = isBlank(raw) ? '' : normalize(raw);
    if (key.length <= MAP_KEY_MAX) return key;
    const hash = crypto.createHash('sha1').update(key).digest('hex');
    return normalize(`${key.slice(0, MAP_KEY_MAX - hash.length - 2).trimEnd()} #${hash}`);
}

/** Chave da equivalência da vítima: o texto inteiro (não só o nome de loja). */
const victimKey = mapKey;

/** Chave da equivalência da natureza. */
const natureKey = mapKey;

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
    hasRepresentative,
    victimKey,
    natureKey,
    isValidKeyword,
    natureText,
    managerKey,
    matchManager,
    codeFromFileName,
};
