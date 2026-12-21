/**
 * @fileoverview Regras PURAS da migração TEMPORÁRIA dos DOCUMENTOS
 * COMPLEMENTARES dos B.O.s (depoimentos de testemunha, termos, fotos em PDF…).
 *
 * Cada PDF tem no nome o código do B.O. no legado (`GIPP.gbo.codigo`) e a
 * descrição: "1234 - Depoimento da testemunha.pdf". Migrar grava, na
 * ocorrência à qual o B.O. (já migrado) está ligado, um COMENTÁRIO (atualização)
 * com a descrição e o PDF anexado. Comentário é registro histórico: vale também
 * para ocorrência finalizada.
 *
 * @module modules/global/domain/ocpp/migration/document-migration.rules
 */

const DocumentIssue = Object.freeze({
    NoCode: 'NO_CODE',
    ReportNotFound: 'REPORT_NOT_FOUND',
    ReportNotMigrated: 'REPORT_NOT_MIGRATED',
    ReportNotLinked: 'REPORT_NOT_LINKED',
    OccurrenceNotFound: 'OCCURRENCE_NOT_FOUND',
});

const DESCRIPTION_MAX = 500;

/**
 * "1234 - Depoimento da testemunha.pdf" → `{ code: 1234, description: 'Depoimento da testemunha' }`.
 * Aceita hífen, travessão, sublinhado, ponto ou só espaço depois do número;
 * zeros à esquerda saem. Sem número na frente → `code: null`.
 */
function parseDocumentName(name) {
    const base = String(name ?? '').trim().replace(/\.pdf$/i, '');
    const m = /^0*(\d+)\s*(?:[-–—_.]+\s*|\s+|$)(.*)$/.exec(base);
    if (!m) return { code: null, description: base.slice(0, DESCRIPTION_MAX) || null };
    const description = m[2].replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();
    return { code: Number(m[1]), description: description.slice(0, DESCRIPTION_MAX) || null };
}

/** Texto do comentário na ocorrência. */
function commentText(row) {
    const what = row.description?.trim() || 'Documento complementar';
    return row.report_number ? `${what} (documento complementar do B.O. ${row.report_number})` : what;
}

/**
 * Resolve uma linha: o B.O. pelo código do legado e a ocorrência dele (ou a
 * escolhida na revisão, `override_occurrence_id`).
 * @param {object} row
 * @param {{ reportByCode: (code:number)=>?{status:string, police_report_id_fk:?number, occurrence_id_fk:?number, report_number:?string},
 *           occurrenceExists: (id:number)=>boolean }} ctx
 */
function resolveDocument(row, ctx) {
    const issues = [];
    const report = row.legacy_code ? ctx.reportByCode(row.legacy_code) : null;
    if (!row.legacy_code) issues.push(DocumentIssue.NoCode);
    else if (!report) issues.push(DocumentIssue.ReportNotFound);
    else if (report.status !== 'migrated' || !report.police_report_id_fk) issues.push(DocumentIssue.ReportNotMigrated);
    let occurrenceId = row.override_occurrence_id ?? report?.occurrence_id_fk ?? null;
    if (row.override_occurrence_id && !ctx.occurrenceExists(row.override_occurrence_id)) {
        issues.push(DocumentIssue.OccurrenceNotFound);
        occurrenceId = null;
    } else if (!occurrenceId && report?.police_report_id_fk) issues.push(DocumentIssue.ReportNotLinked);
    // Ocorrência escolhida à mão dispensa o B.O.
    const finalIssues = row.override_occurrence_id && occurrenceId ? [] : issues;
    return {
        resolved: { police_report_id_fk: report?.police_report_id_fk ?? null, occurrence_id_fk: occurrenceId },
        issues: finalIssues,
    };
}

module.exports = { DocumentIssue, DESCRIPTION_MAX, parseDocumentName, commentText, resolveDocument };
