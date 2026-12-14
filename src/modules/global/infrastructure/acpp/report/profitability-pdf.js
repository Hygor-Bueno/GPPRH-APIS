'use strict';

/**
 * @fileoverview PDF da análise de Lucratividade: os blocos de
 * `report-pdf-content` viram HTML (A4, mesmo visual do reportlab da
 * ferramenta Python) e o Puppeteer imprime. O gráfico da ponte é SVG inline —
 * sem rede, sem matplotlib.
 *
 * @module modules/global/infrastructure/acpp/report/profitability-pdf
 */

const { pp, pctTrunc, fixed, MINUS } = require('../../../domain/acpp/report/report-format');

const BLUE = '#1F3864';
const FONT = "Arial, 'Liberation Sans', 'DejaVu Sans', sans-serif";

const esc = s => String(s ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// ------------------------------------------------------------------ gráfico
/** Passo "redondo" (1, 2, 2,5, 5 × 10ⁿ) para ~6 marcas no eixo. */
function niceStep(span) {
    const raw = span / 6;
    const pow = 10 ** Math.floor(Math.log10(raw));
    for (const m of [1, 2, 2.5, 5, 10]) if (raw <= m * pow) return m * pow;
    return 10 * pow;
}

/** Casas decimais do passo ("0.25" → 2, "2.5" → 1, "5" → 0). */
const stepDecimals = step => (fixed(step, 6).replace(/0+$/, '').split('.')[1] || '').length;

const tickLabel = (v, step) => {
    const s = fixed(v, stepDecimals(step)).replace('.', ',');
    return s.startsWith('-') ? MINUS + s.slice(1) : s;
};

/**
 * Cascata da margem: barra inicial (rótulo = margem P1), um degrau por
 * efeito (verde somou, vermelho tirou) e a barra final cinza (variação
 * acumulada, rótulo = margem P2). Eixo em p.p.
 * @param {{ start: number, end: number, steps: { label: string, value: number }[] }} chart
 */
function waterfallSvg(chart) {
    const W = 1000;
    const H = 420;
    const left = 78;
    const right = W - 12;
    const top = 44;
    const bottom = 338;
    const n = chart.steps.length + 2;
    const slot = (right - left) / n;
    const barW = slot * 0.7;

    let run = 0;
    const bars = chart.steps.map(s => {
        const from = run;
        run += s.value;
        return { ...s, from: from * 100, to: run * 100 };
    });
    const endV = run * 100;
    const values = [0, endV, ...bars.flatMap(b => [b.from, b.to])];
    let lo = Math.min(...values);
    let hi = Math.max(...values);
    if (hi - lo < 1e-9) { hi += 0.5; lo -= 0.5; }
    const span = hi - lo;
    lo -= span * 0.08;
    hi += span * 0.12;
    const step = niceStep(hi - lo);
    const y = v => bottom - ((v - lo) / (hi - lo)) * (bottom - top);
    const cx = i => left + slot * (i + 0.5);

    const out = [];
    out.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="100%" font-family="${esc(FONT)}">`);
    out.push(`<text x="${left}" y="22" font-size="16" fill="#000">Ponte da margem — verde somou, vermelho tirou (em pontos percentuais)</text>`);
    // eixo y
    for (let t = Math.ceil(lo / step) * step; t <= hi + 1e-9; t += step) {
        const v = Math.abs(t) < step / 1e6 ? 0 : t;
        out.push(`<line x1="${left - 5}" x2="${left}" y1="${y(v)}" y2="${y(v)}" stroke="#000" stroke-width="1"/>`);
        out.push(`<text x="${left - 8}" y="${y(v) + 4.5}" font-size="13" text-anchor="end">${esc(tickLabel(v, step))}</text>`);
    }
    out.push(`<line x1="${left}" x2="${left}" y1="${top}" y2="${bottom}" stroke="#000" stroke-width="1"/>`);
    out.push(`<line x1="${left}" x2="${right}" y1="${bottom}" y2="${bottom}" stroke="#000" stroke-width="1"/>`);
    out.push(`<text transform="translate(18 ${(top + bottom) / 2}) rotate(-90)" font-size="14" text-anchor="middle">variação acumulada (p.p.)</text>`);
    out.push(`<line x1="${left}" x2="${right}" y1="${y(0)}" y2="${y(0)}" stroke="#888" stroke-width="1.2"/>`);

    const label = (i, text) => {
        text.split('\n').forEach((line, k) => {
            out.push(`<text x="${cx(i)}" y="${bottom + 18 + k * 15}" font-size="13" text-anchor="middle">${esc(line)}</text>`);
        });
    };
    // início
    out.push(`<text x="${cx(0)}" y="${y(0) - 4}" font-size="14" font-weight="bold" text-anchor="middle">${esc(pctTrunc(chart.start))}</text>`);
    label(0, 'Margem\nperíodo 1');
    // degraus
    bars.forEach((b, k) => {
        const i = k + 1;
        const y0 = y(Math.max(b.from, b.to));
        const h = Math.max(Math.abs(y(b.from) - y(b.to)), 0.6);
        const pos = b.value >= 0;
        out.push(`<rect x="${cx(i) - barW / 2}" y="${y0}" width="${barW}" height="${h}" fill="${pos ? '#6CC46C' : '#E07B7B'}"/>`);
        const ty = pos ? y(b.to) - 4 : y(b.to) + 14;
        out.push(`<text x="${cx(i)}" y="${ty}" font-size="13" text-anchor="middle">${esc(pp(b.value))}</text>`);
        label(i, b.label);
    });
    // fim
    const iEnd = n - 1;
    const yTop = y(Math.max(endV, 0));
    out.push(`<rect x="${cx(iEnd) - barW / 2}" y="${yTop}" width="${barW}" height="${Math.max(Math.abs(y(endV) - y(0)), 0.6)}" fill="#BBBBBB"/>`);
    out.push(`<text x="${cx(iEnd)}" y="${yTop - 4}" font-size="14" font-weight="bold" text-anchor="middle">${esc(pctTrunc(chart.end))}</text>`);
    label(iEnd, 'Margem\nperíodo 2');
    out.push('</svg>');
    return out.join('');
}

// ------------------------------------------------------------------ HTML
const CSS = `
@page { size: A4; }
* { box-sizing: border-box; }
body { margin: 0; font-family: ${FONT}; color: #000; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.title { font-weight: bold; font-size: 16pt; line-height: 20pt; color: ${BLUE}; margin: 0 0 4pt; }
.subtitle { font-size: 9pt; line-height: 12pt; color: #555; margin: 0 0 10pt; }
h2 { font-size: 12.5pt; line-height: 16pt; color: ${BLUE}; margin: 12pt 0 6pt; break-after: avoid; page-break-after: avoid; }
h3 { font-size: 10.5pt; line-height: 14pt; color: ${BLUE}; margin: 8pt 0 4pt; break-after: avoid; page-break-after: avoid; }
p { font-size: 9.5pt; line-height: 13.5pt; margin: 0 0 5pt; }
.note { font-size: 8pt; line-height: 10.5pt; color: #555; margin: 0 0 6pt; }
.space { margin-top: 6pt; }
ul, ol { margin: 0 0 5pt; padding-left: 12pt; }
li { font-size: 9.5pt; line-height: 13.5pt; margin: 0 0 3pt; padding-left: 2pt; }
table { border-collapse: collapse; table-layout: fixed; margin: 4pt 0 6pt; }
thead { display: table-header-group; }
tr { break-inside: avoid; page-break-inside: avoid; }
th, td { border: 0.3pt solid #BFBFBF; padding: 3pt 6pt; font-size: 8pt; line-height: 10pt; vertical-align: middle; text-align: left; overflow-wrap: anywhere; }
th { background: ${BLUE}; color: #fff; font-weight: bold; }
tbody tr:nth-child(even) td { background: #F2F2F2; }
.keep { break-inside: avoid; page-break-inside: avoid; }
.chart { width: 17.5cm; margin: 0 0 4pt; }
.pagebreak { break-before: page; page-break-before: always; }
`;

/** Fundo das células destacadas (`highlight`), o `#F8D7DA` do reportlab. */
const HIGHLIGHT = '#F8D7DA';

/**
 * Tabela. `highlight` (opcional): `[[linha, coluna], ...]`, linha contada a
 * partir de 0 dentro de `rows` — a célula ganha fundo vermelho claro.
 */
function tableHtml(b) {
    const total = b.widths.reduce((s, w) => s + w, 0);
    const cols = b.widths.map(w => `<col style="width:${w}cm">`).join('');
    const head = `<tr>${b.header.map(h => `<th>${esc(h)}</th>`).join('')}</tr>`;
    const marked = new Set((b.highlight || []).map(([r, c]) => `${r}|${c}`));
    const td = (c, i, j) => (marked.has(`${i}|${j}`) ? `<td style="background:${HIGHLIGHT}">${esc(c)}</td>` : `<td>${esc(c)}</td>`);
    const body = b.rows.map((r, i) => `<tr>${r.map((c, j) => td(c, i, j)).join('')}</tr>`).join('');
    return `<table class="${b.keepTogether ? 'keep' : ''}" style="width:${total}cm"><colgroup>${cols}</colgroup><thead>${head}</thead><tbody>${body}</tbody></table>`;
}

function blockHtml(b) {
    const bold = b.bold ? `<b>${esc(b.bold)}</b> ` : '';
    switch (b.type) {
    case 'title': return `<div class="title">${esc(b.text)}</div>`;
    case 'subtitle': return `<div class="subtitle">${esc(b.text)}</div>`;
    case 'h2': return `<h2>${esc(b.text)}</h2>`;
    case 'h3': return `<h3>${esc(b.text)}</h3>`;
    case 'p': return `<p>${bold}${esc(b.text)}</p>`;
    case 'note': return `<p class="note${b.spaceBefore ? ' space' : ''}">${esc(b.text)}</p>`;
    case 'bullets': {
        const tag = b.ordered ? 'ol' : 'ul';
        return `<${tag}>${b.items.map(i => `<li>${i.bold ? `<b>${esc(i.bold)}</b> ` : ''}${esc(i.text)}</li>`).join('')}</${tag}>`;
    }
    case 'table': return tableHtml(b);
    case 'chart': return `<div class="chart keep">${waterfallSvg(b)}</div>`;
    case 'pagebreak': return '<div class="pagebreak"></div>';
    default: return '';
    }
}

/**
 * @param {{ title: string, blocks: object[] }} content - de `buildPdfContent`
 * @returns {string}
 */
function renderProfitabilityHtml(content) {
    return `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><title>${esc(content.title)}</title>`
        + `<style>${CSS}</style></head><body>${content.blocks.map(blockHtml).join('\n')}</body></html>`;
}

/** Rodapé de cada página: título (até 110 caracteres) e "Página N". */
function footerTemplate(title) {
    return `<div style="width:100%; font-family:${esc(FONT)}; font-size:7.5pt; color:#777; padding:0 15mm; display:flex; justify-content:space-between;">`
        + `<span>${esc(String(title).slice(0, 110))}</span><span>Página <span class="pageNumber"></span></span></div>`;
}

/** Margens do PDF da ferramenta Python (1,5 cm nas laterais). */
const PDF_MARGIN = Object.freeze({ top: '14mm', right: '15mm', bottom: '16mm', left: '15mm' });

/**
 * Renderiza o PDF com o adapter Puppeteer compartilhado.
 * @param {{ renderPdf: (input: object) => Promise<Buffer> }} renderer - `PuppeteerTaskDossierRenderer`
 * @param {{ title: string, blocks: object[] }} content
 * @returns {Promise<Buffer>}
 */
function renderProfitabilityPdf(renderer, content) {
    return renderer.renderPdf({
        html: renderProfitabilityHtml(content),
        headerTemplate: '<span></span>',
        footerTemplate: footerTemplate(content.title),
        margin: PDF_MARGIN,
    });
}

module.exports = { renderProfitabilityHtml, renderProfitabilityPdf, waterfallSvg, footerTemplate, PDF_MARGIN };
