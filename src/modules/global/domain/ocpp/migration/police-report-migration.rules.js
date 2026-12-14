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

const crypto = require('crypto');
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

/** Termos de uma palavra-chave: "furto + tenta" → ['furto', 'tenta'] (TODOS precisam aparecer). */
const termsOf = (keyword) => String(keyword ?? '').split('+').map((t) => haystackOf(t).trim()).filter(Boolean);

/** Palavra-chave válida: cada termo com 3 caracteres ou mais. */
const isValidKeyword = (keyword) => termsOf(keyword).length > 0 && termsOf(keyword).every((t) => t.length >= 3);

/** Todo termo de `a` está dentro de um termo de `b`. */
const within = (a, b) => a.terms.every((t) => b.terms.some((u) => u.includes(t)));

/** `b` é mais específica que `a` e a cobre ("furto" ⊂ "furto + tenta"; "roubo" ⊂ "tentativa de roubo"). */
const coveredBy = (a, b) => within(a, b) && !within(b, a);

/**
 * Palavras-chave cadastradas encontradas no texto (sem acento, caixa nem
 * pontuação: "Av. Exemplo, 456" acha "AV EXEMPLO 456"). Uma palavra-chave
 * pode ter vários termos ligados por "+" — vale só se TODOS aparecem
 * ("furto + tenta + estabelecimento"). A mais específica tira da disputa a
 * que ela cobre ("furto" sai quando "furto + tenta" também bateu). Se ainda
 * sobram destinos diferentes, é ambígua e devolve os candidatos; com
 * `longestWins` (lojas), antes disso vence a mais longa.
 * @param {string} text
 * @param {Array<{keyword: string, target: string|number}>} keywords
 * @param {{ longestWins?: boolean }} [options]
 * @returns {?{ target?: string, ambiguous?: true, candidates?: string[] }} `null` se nenhuma bateu
 */
function matchKeywords(text, keywords, { longestWins = false } = {}) {
    const haystack = haystackOf(text);
    const hits = keywords
        .map((k) => ({ terms: termsOf(k.keyword), target: String(k.target) }))
        .map((k) => ({ ...k, size: k.terms.join('').length }))
        .filter((k) => k.terms.length && k.terms.every((t) => t.length >= 3 && haystack.includes(` ${t}`)));
    if (hits.length === 0) return null;
    const specific = hits.filter((h) => !hits.some((o) => coveredBy(h, o)));
    const targets = [...new Set(specific.map((h) => h.target))];
    if (targets.length === 1) return { target: targets[0] };
    if (longestWins) {
        const longest = Math.max(...specific.map((h) => h.size));
        const top = new Set(specific.filter((h) => h.size === longest).map((h) => h.target));
        if (top.size === 1) return { target: [...top][0] };
    }
    return { ambiguous: true, candidates: targets };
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
        ...list.map((t) => () => fromKeyword(matchKeywords(t, rules, { longestWins: true }))),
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
    const hit = matchKeywords(text, keywords.map((k) => ({ keyword: k.keyword, target: k.natureId })));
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
    if (!row.representative_mat) issues.push(ReportIssue.RepresentativeUnresolved);
    if (!row.file_id_fk) issues.push(ReportIssue.PdfMissing);

    return {
        resolved: {
            report_number: number, report_date: date, branch_code: branch.code ?? null, nature_id_fk: nature.id ?? null,
            nature_candidates: nature.candidates?.length ? nature.candidates.join(',') : null,
        },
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
    victimKey,
    natureKey,
    isValidKeyword,
    managerKey,
    matchManager,
    codeFromFileName,
};
