'use strict';

/**
 * @fileoverview Regras da fila de análises do ACPP (tabela `acpp_reports`):
 * estados, estimativa de tempo, nome dos arquivos baixados e o formato que a
 * tela recebe. Porte do `historico()` / `_nome_arquivo()` do `app.py` da
 * ferramenta Python.
 *
 * @module modules/global/domain/acpp/report/report-job.rules
 */

const REPORT_STATUS = Object.freeze({
    QUEUED: 'queued',
    RUNNING: 'running',
    DONE: 'done',
    ERROR: 'error',
    CANCELLED: 'cancelled',
    /** O worker parou no meio (deploy, reinício do container). */
    INTERRUPTED: 'interrupted',
});

const ACTIVE_STATUSES = Object.freeze([REPORT_STATUS.QUEUED, REPORT_STATUS.RUNNING]);

const REPORT_KIND = Object.freeze({ PROFITABILITY: 'profitability', STOCK: 'stock' });

const REPORT_FILE_TYPES = Object.freeze(['xlsx', 'pdf']);

const MESSAGES = Object.freeze({
    queued: 'Na fila',
    start: 'Consultando o banco do Consinco...',
    excel: 'Gerando a planilha...',
    pdf: 'Gerando o PDF...',
    done: 'Concluído',
    cancelling: 'Cancelando...',
    cancelled: 'Cancelado pelo usuário',
    interrupted: 'Interrompido (servidor reiniciado). Gere a análise de novo.',
    failed: 'Não foi possível gerar a análise. Tente de novo; se repetir, avise a TI.',
});

/**
 * "3 a 5 min" a partir da duração (s) das últimas análises concluídas.
 * Precisa de pelo menos duas, como no Python.
 * @param {number[]} seconds
 * @returns {{min_minutes:number, max_minutes:number, label:string}|null}
 */
function estimateFromDurations(seconds) {
    const list = (seconds || []).filter(s => Number.isFinite(s) && s >= 0).sort((a, b) => a - b);
    if (list.length < 2) return null;
    const lo = Math.max(1, Math.floor(list[0] / 60));
    const hi = Math.max(lo, Math.ceil(list[list.length - 1] / 60));
    return { min_minutes: lo, max_minutes: hi, label: lo === hi ? `${lo} min` : `${lo} a ${hi} min` };
}

/** "2026-10-01" → "01-10-2026". */
const brDash = iso => (iso ? `${iso.slice(8, 10)}-${iso.slice(5, 7)}-${iso.slice(0, 4)}` : '');

/**
 * Nome do arquivo baixado, como o Python:
 * `Analise_Lucratividade_{lojas}_{filtros}_{p1}_a_{p1}_x_{p2}_a_{p2}_gerado_{dia}.xlsx`, ou
 * `Analise_Estoque_{lojas}_{filtros}[_{data1}_x_{data2}]_gerado_{dia}.xlsx` no estoque.
 * @param {{ request: object, p1_start:string, p1_end:string, p2_start:string, p2_end:string,
 *   created_at:string, finished_at?:string|null }} job
 * @param {'xlsx'|'pdf'} ext
 */
function downloadFileName(job, ext) {
    const r = job.request || {};
    const extra = [r.categoriesLabel, r.buyersLabel, r.suppliersLabel, r.productsLabel]
        .filter(Boolean).map(s => `_${s}`).join('');
    const generated = brDash(String(job.finished_at || job.created_at || '').slice(0, 10));
    const name = job.kind === REPORT_KIND.STOCK
        ? `Analise_Estoque_${r.storesLabel || 'Lojas'}${extra}${job.p1_start ? `_${brDash(job.p1_start)}_x_${brDash(job.p2_start)}` : ''}`
            + `_gerado_${generated}.${ext}`
        : `Analise_Lucratividade_${r.storesLabel || 'Lojas'}${extra}_${brDash(job.p1_start)}_a_${brDash(job.p1_end)}_x_`
        + `${brDash(job.p2_start)}_a_${brDash(job.p2_end)}_gerado_${generated}.${ext}`;
    return name.replace(/ /g, '_').replace(/[,:]/g, '').replace(/\//g, '-').replace(/[\\?*"<>|]/g, '');
}

/**
 * Nome curto com que o arquivo entra no `_files` (o de download é montado na
 * hora). Curto de propósito: o `FileService` corta o nome em 200 caracteres,
 * e o de download, com filtros, passa disso e perderia a extensão.
 */
const storedFileName = (id, ext) => `acpp-report-${String(id).padStart(6, '0')}.${ext}`;

/**
 * Linha da tabela → o que a tela recebe.
 * @param {object} row
 * @param {{ position?: number|null, canCancel?: boolean }} [extra]
 */
function toPublicJob(row, { position = null, canCancel = false } = {}) {
    const done = row.status === REPORT_STATUS.DONE;
    const request = row.request || {};
    return {
        id: Number(row.id),
        kind: row.kind,
        /** Estoque: `today` (só a foto de hoje) ou `compare` (Data 1 x Data 2). */
        mode: row.kind === REPORT_KIND.STOCK ? (request.mode || 'today') : null,
        status: row.status,
        message: row.message,
        requested_by: { id: Number(row.requested_by), name: row.requested_by_name },
        stores: request.storesLabel || '',
        filters: row.filters_label || '',
        /** Estoque só de hoje não tem período 1. */
        p1: row.p1_start ? { start: row.p1_start, end: row.p1_end } : null,
        p2: { start: row.p2_start, end: row.p2_end },
        created_at: row.created_at,
        started_at: row.started_at,
        finished_at: row.finished_at,
        elapsed_seconds: row.status === REPORT_STATUS.RUNNING && row.elapsed_seconds !== null ? Number(row.elapsed_seconds) : null,
        duration_seconds: done && row.duration_seconds !== null ? Number(row.duration_seconds) : null,
        queue_position: row.status === REPORT_STATUS.QUEUED ? position : null,
        margin0: row.margin0 === null || row.margin0 === undefined ? null : Number(row.margin0),
        margin1: row.margin1 === null || row.margin1 === undefined ? null : Number(row.margin1),
        /** Estoque: valor (custo) e itens com saldo hoje; v1/v2 = valor nas duas datas da comparação. */
        summary: row.summary && typeof row.summary === 'object' ? row.summary : null,
        warnings: Array.isArray(row.warnings) ? row.warnings : [],
        can_cancel: canCancel && ACTIVE_STATUSES.includes(row.status),
        files: done && row.xlsx_file_id && row.pdf_file_id
            ?{ xlsx: downloadFileName(row, 'xlsx'), pdf: downloadFileName(row, 'pdf') }
            : null,
    };
}

module.exports = {
    REPORT_STATUS,
    ACTIVE_STATUSES,
    REPORT_KIND,
    REPORT_FILE_TYPES,
    MESSAGES,
    estimateFromDurations,
    downloadFileName,
    storedFileName,
    toPublicJob,
};
