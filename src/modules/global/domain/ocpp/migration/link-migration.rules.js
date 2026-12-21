/**
 * @fileoverview Regras PURAS da migração TEMPORÁRIA dos VÍNCULOS ocorrência ×
 * B.O.: uma planilha que diz, para cada ocorrência, qual o número do B.O.
 *
 * Planilha: `Ocorrência | Loja | Data | Mês | Semana | Natureza | Descrição |
 * BO | Nº do Boletim de Ocorrência`, achada pelo NOME da coluna (Mês e
 * Semana são ignoradas). Nada é criado: a ocorrência e o B.O. já estão no
 * OCPP; a migração só preenche `ocpp_police_reports.occurrence_id_fk`.
 *
 * - Ocorrência: mesma loja (equivalência/nome, como nas planilhas de
 *   ocorrências) e mesma data; desempata pelo título ("Ocorrência"). Uma só
 *   naquele dia e loja vale mesmo com título diferente. Sem nenhuma: sugere
 *   as da loja até 3 dias antes/depois.
 * - B.O.: pelo número entre os B.O.s do OCPP (sem pontuação nem zeros à
 *   esquerda). Mais de um: desempata pela loja.
 * - Sem número e "BO" vazio/não: a linha é ignorada (não houve B.O.).
 * - Marcada na revisão como comentário (`as_update`): o texto do número vira
 *   atualização da ocorrência ao migrar — também em ocorrência finalizada.
 * - Pendência marcada à mão na revisão (`manual_pending_reason`): igual ao
 *   "Aguardando", com o motivo escrito na revisão.
 * - "Aguardando" no número ("Aguardando B.O. - Renato - 08.06"): o B.O. ainda
 *   não saiu. Não procura B.O.; migrar marca a ocorrência como PENDENTE
 *   (status 2) com esse texto em `pending_reason`.
 *
 * @module modules/global/domain/ocpp/migration/link-migration.rules
 */

const { normalize, haystackOf } = require('./text.rules');
const { rowDate, storeKey, matchBranch } = require('./occurrence-migration.rules');

const LinkIssue = Object.freeze({
    DateInvalid: 'DATE_INVALID',
    BranchUnmapped: 'BRANCH_UNMAPPED',
    BranchAmbiguous: 'BRANCH_AMBIGUOUS',
    OccurrenceNotFound: 'OCCURRENCE_NOT_FOUND',
    OccurrenceAmbiguous: 'OCCURRENCE_AMBIGUOUS',
    OccurrenceClosed: 'OCCURRENCE_CLOSED',
    ReportNumberEmpty: 'REPORT_NUMBER_EMPTY',
    ReportNotFound: 'REPORT_NOT_FOUND',
    ReportAmbiguous: 'REPORT_AMBIGUOUS',
    ReportLinkedElsewhere: 'REPORT_LINKED_ELSEWHERE',
    /** Marcada como comentário, mas o campo está vazio. */
    UpdateTextEmpty: 'UPDATE_TEXT_EMPTY',
    NoReport: 'NO_REPORT',
});

/** `ocpp_occurrences.status` finalizada (ver `ocpp.enums`). */
const CLOSED = 1;
/** Texto do número que diz que o B.O. ainda não saiu (comparado sem acento/caixa). */
const AWAITING_WORD = 'aguardando';
/** `ocpp_occurrences.pending_reason` (ver `PENDING_REASON_MAX` do OCPP). */
const PENDING_REASON_MAX = 500;
/** Sem ocorrência no dia: sugere as da loja até este tanto de dias antes/depois. */
const NEAR_DAYS = 3;

/** Nome da coluna (sem acento, caixa nem pontuação: "Nº do Boletim" → "n do boletim") → campo bruto. */
const LINK_HEADER_FIELDS = Object.freeze({
    'ocorrencia': 'raw_title', 'titulo': 'raw_title', 'caso': 'raw_title',
    'loja': 'raw_store', 'filial': 'raw_store', 'unidade': 'raw_store',
    'data': 'raw_date', 'data da ocorrencia': 'raw_date',
    'natureza': 'raw_nature',
    'descricao': 'raw_description',
    'bo': 'raw_has_report', 'b o': 'raw_has_report', 'tem bo': 'raw_has_report',
    'n do boletim de ocorrencia': 'raw_report_number', 'no do boletim de ocorrencia': 'raw_report_number',
    'numero do boletim de ocorrencia': 'raw_report_number', 'n do bo': 'raw_report_number',
    'numero do bo': 'raw_report_number', 'n bo': 'raw_report_number', 'boletim de ocorrencia': 'raw_report_number',
});

const LINK_REQUIRED = ['raw_date', 'raw_store', 'raw_report_number'];

const headerKey = (cell) => haystackOf(cell).trim();

/** Igual ao `mapHeader` das ocorrências, com as colunas desta planilha. */
function mapLinkHeader(cells) {
    const columns = {};
    cells.forEach((cell, index) => {
        const field = LINK_HEADER_FIELDS[headerKey(cell)];
        if (field && columns[field] === undefined) columns[field] = index;
    });
    return { columns, missing: LINK_REQUIRED.filter((f) => columns[f] === undefined) };
}

/** Como o leitor de planilhas lê esta (campos, limites e o erro de cabeçalho). */
const LINK_SHEET_LAYOUT = Object.freeze({
    mapHeader: mapLinkHeader,
    fields: ['raw_date', 'raw_store', 'raw_title', 'raw_nature', 'raw_description', 'raw_has_report', 'raw_report_number'],
    limits: { raw_date: 50, raw_store: 255, raw_title: 500, raw_nature: 255, raw_has_report: 50, raw_report_number: 100 },
    headerError: 'Cabeçalho não encontrado (Loja, Data e Nº do Boletim de Ocorrência).',
});

/** Número do B.O. comparável: maiúsculo, sem pontuação e sem zeros à esquerda ("0001.234/2023" = "1234/2023"). */
function reportKey(value) {
    return String(value ?? '').toUpperCase().replace(/\d+/g, (d) => d.replace(/^0+(?=\d)/, '')).replace(/[^A-Z0-9]/g, '');
}

/** Coluna "BO": sim / não / não sei (`null`). */
function hasReportFlag(value) {
    const key = haystackOf(value).trim();
    if (['sim', 's', 'x', 'yes', '1', 'bo', 'com bo'].includes(key)) return true;
    if (['', 'nao', 'n', '0', 'sem bo', 'nao houve'].includes(key)) return false;
    return null;
}

function branchOf(row, ctx) {
    const key = storeKey(row.raw_store);
    const mapped = ctx.maps.branch.get(key);
    if (mapped) return { codes: [String(mapped)] };
    const found = matchBranch(key, ctx.branches);
    if (found.code) return { codes: [String(found.code)] };
    return { codes: (found.candidates ?? []).map(String), issue: found.issue };
}

const shiftDate = (iso, days) => {
    const d = new Date(`${iso}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
};

/** Ocorrências da loja perto da data (sugestão quando não há nenhuma no dia). */
function nearby(date, codes, ctx) {
    const list = [];
    for (let i = -NEAR_DAYS; i <= NEAR_DAYS; i++) {
        if (i !== 0) list.push(...(ctx.occurrencesOn(shiftDate(date, i)) ?? []).filter((o) => codes.includes(String(o.branch_code))));
    }
    return list;
}

/**
 * Ocorrência da linha. `{ id, closed }` ou `{ issue, candidates }`.
 * @param {{codes: string[]}} branch - lojas possíveis
 */
function resolveOccurrence(row, branch, ctx) {
    if (row.override_occurrence_id) {
        const chosen = ctx.occurrenceById(Number(row.override_occurrence_id));
        return chosen ? { id: chosen.id, closed: Number(chosen.status) === CLOSED } : { issue: LinkIssue.OccurrenceNotFound, candidates: [] };
    }
    const date = rowDate(row);
    if (!date || !branch.codes.length) return { candidates: [] };
    const sameDay = (ctx.occurrencesOn(date) ?? []).filter((o) => branch.codes.includes(String(o.branch_code)));
    const title = normalize(row.raw_title);
    const exact = title ? sameDay.filter((o) => normalize(o.title) === title) : [];
    const pick = exact.length === 1 ? exact[0] : sameDay.length === 1 && branch.codes.length === 1 ? sameDay[0] : null;
    if (pick) return { id: pick.id, closed: Number(pick.status) === CLOSED };
    if (sameDay.length) return { issue: LinkIssue.OccurrenceAmbiguous, candidates: (exact.length ? exact : sameDay).map((o) => o.id) };
    return { issue: LinkIssue.OccurrenceNotFound, candidates: nearby(date, branch.codes, ctx).map((o) => o.id) };
}

/** B.O. da linha. `{ id, linkedTo }`, `{ issue, candidates }` ou `{ skip: true }` (não houve B.O.). */
function resolveReport(row, branch, ctx) {
    if (row.override_police_report_id) {
        const chosen = ctx.reportById(Number(row.override_police_report_id));
        return chosen ? { id: chosen.id, linkedTo: chosen.occurrence_id_fk ?? null } : { issue: LinkIssue.ReportNotFound, candidates: [] };
    }
    const key = reportKey(row.raw_report_number);
    if (!key) return hasReportFlag(row.raw_has_report) === true ? { issue: LinkIssue.ReportNumberEmpty, candidates: [] } : { skip: true };
    const found = ctx.reportsByKey.get(key) ?? [];
    const inStore = found.length > 1 ? found.filter((r) => branch.codes.includes(String(r.branch_code))) : found;
    if (inStore.length === 1) return { id: inStore[0].id, linkedTo: inStore[0].occurrence_id_fk ?? null };
    if (found.length) return { issue: LinkIssue.ReportAmbiguous, candidates: found.map((r) => r.id) };
    return { issue: LinkIssue.ReportNotFound, candidates: [] };
}

/**
 * O texto da pendência quando o número diz "Aguardando…" — ou `null`. B.O.
 * escolhido na revisão vence (a linha volta a ser vínculo).
 */
function awaitingReason(row) {
    if (row.override_police_report_id) return null;
    const text = String(row.raw_report_number ?? '').replace(/\s+/g, ' ').trim();
    return haystackOf(text).includes(AWAITING_WORD) ? text.slice(0, PENDING_REASON_MAX) : null;
}

const csv = (ids) => (ids?.length ? [...new Set(ids)].join(',').slice(0, 255) : null);

/**
 * Resolve uma linha. `skip` = sem B.O. (vira ignorada com `NO_REPORT`).
 * Com `resolved.pending_reason`, migrar marca a ocorrência como pendente em
 * vez de vincular B.O.
 * @param {object} row - linha da tabela intermediária
 * @param {{ branches, maps: {branch: Map}, occurrencesOn: (date) => object[], occurrenceById, reportsByKey: Map, reportById }} ctx
 * @returns {{ resolved: object, issues: string[], skip?: true }}
 */
/**
 * Linha marcada na revisão como COMENTÁRIO (o "Nº do B.O." é um texto, não um
 * número): não procura B.O.; migrar grava o texto como atualização da
 * ocorrência. B.O. escolhido na revisão vence.
 */
const isUpdate = (row) => Boolean(row.as_update) && !row.override_police_report_id;

/**
 * Pendência marcada à mão na revisão (`manual_pending_reason`): como o
 * "Aguardando…", migrar deixa a ocorrência pendente com esse motivo. B.O.
 * escolhido na revisão vence.
 */
function manualPendingReason(row) {
    if (row.override_police_report_id) return null;
    const text = String(row.manual_pending_reason ?? '').replace(/\s+/g, ' ').trim();
    return text ? text.slice(0, PENDING_REASON_MAX) : null;
}

function resolveLink(row, ctx) {
    const branch = branchOf(row, ctx);
    const manual = manualPendingReason(row);
    const asUpdate = !manual && isUpdate(row);
    const pendingReason = manual ?? (asUpdate ? null : awaitingReason(row));
    const report = asUpdate || pendingReason ? {} : resolveReport(row, branch, ctx);
    if (report.skip) return { resolved: emptyResolution(), issues: [LinkIssue.NoReport], skip: true };
    const occurrence = resolveOccurrence(row, branch, ctx);
    const issues = [];
    if (!row.override_occurrence_id && !rowDate(row)) issues.push(LinkIssue.DateInvalid);
    if (!row.override_occurrence_id && branch.issue) issues.push(branch.issue);
    [occurrence.issue, report.issue].filter(Boolean).forEach((i) => issues.push(i));
    if (asUpdate && !String(row.raw_report_number ?? '').trim()) issues.push(LinkIssue.UpdateTextEmpty);
    // Comentário é registro histórico: vale também para ocorrência finalizada.
    if (occurrence.id && occurrence.closed && !asUpdate) issues.push(LinkIssue.OccurrenceClosed);
    if (occurrence.id && report.id && report.linkedTo && report.linkedTo !== occurrence.id) issues.push(LinkIssue.ReportLinkedElsewhere);
    return {
        resolved: {
            occurrence_id_fk: occurrence.id ?? null,
            police_report_id_fk: report.id ?? null,
            occurrence_candidates: csv(occurrence.candidates),
            police_report_candidates: csv(report.candidates),
            pending_reason: pendingReason,
        },
        issues: [...new Set(issues)],
    };
}

function emptyResolution() {
    return { occurrence_id_fk: null, police_report_id_fk: null, occurrence_candidates: null, police_report_candidates: null, pending_reason: null };
}

module.exports = {
    LinkIssue,
    LINK_HEADER_FIELDS,
    LINK_SHEET_LAYOUT,
    mapLinkHeader,
    reportKey,
    hasReportFlag,
    awaitingReason,
    isUpdate,
    manualPendingReason,
    resolveLink,
};
