'use strict';

/**
 * Formatação por marcas, no jeito do WhatsApp, para texto de chat e de
 * comentário do GTPP: `*negrito*`, `_itálico_`, `~riscado~`, `` `código` ``,
 * `- lista`, `1. numerada`, `> citação`, `[texto](https://...)` e link solto.
 *
 * O banco guarda texto puro (o app mobile e quem não interpreta veem as
 * marcas, ainda legíveis). Aqui é só o desenho para o PDF do dossiê:
 * `marksToHtml` ESCAPA cada pedaço de texto e só ela monta as tags — texto do
 * usuário nunca vira marcação.
 *
 * ⚠️ Mesma regra do front em
 * `gipp_enterprises/src/shared/lib/utils/marks.ts` — mudou lá, mude aqui.
 */

const EMPHASIS = { '*': 'b', _: 'i', '~': 's' };
const MAX_DEPTH = 4;

const isWordChar = (ch) => Boolean(ch) && /[\p{L}\p{N}]/u.test(ch);
const isSpace = (ch) => !ch || /\s/.test(ch);

/** Só http/https — `javascript:` e companhia nunca viram link. */
function safeHref(raw) {
    try {
        const url = new URL(raw);
        return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
    } catch {
        return null;
    }
}

const LINK_PATTERN = /\[([^\]\n]{1,200})\]\((https?:\/\/[^\s)]{1,2000})\)|https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"]/gi;

function pushText(out, v) {
    if (!v) return;
    const last = out[out.length - 1];
    if (last && last.t === 'text') last.v += v;
    else out.push({ t: 'text', v });
}

function parseEmphasis(s, depth) {
    const out = [];
    let i = 0;
    let plainStart = 0;

    while (i < s.length) {
        const ch = s[i];

        if (ch === '`') {
            const close = s.indexOf('`', i + 1);
            if (close > i + 1) {
                pushText(out, s.slice(plainStart, i));
                out.push({ t: 'code', v: s.slice(i + 1, close) });
                i = close + 1;
                plainStart = i;
                continue;
            }
        }

        const kind = EMPHASIS[ch];
        if (kind && depth < MAX_DEPTH && !isWordChar(s[i - 1]) && s[i - 1] !== ch && !isSpace(s[i + 1]) && s[i + 1] !== ch) {
            let close = -1;
            for (let j = i + 2; j < s.length; j += 1) {
                if (s[j] === ch && !isSpace(s[j - 1]) && !isWordChar(s[j + 1]) && s[j + 1] !== ch) {
                    close = j;
                    break;
                }
            }
            if (close > 0) {
                pushText(out, s.slice(plainStart, i));
                out.push({ t: kind, c: parseEmphasis(s.slice(i + 1, close), depth + 1) });
                i = close + 1;
                plainStart = i;
                continue;
            }
        }
        i += 1;
    }
    pushText(out, s.slice(plainStart));
    return out;
}

function parseInline(s, depth = 0) {
    const out = [];
    let last = 0;
    const merge = (nodes) => nodes.forEach((n) => (n.t === 'text' ? pushText(out, n.v) : out.push(n)));
    for (const match of s.matchAll(LINK_PATTERN)) {
        const at = match.index ?? 0;
        const [whole, label, target] = match;
        const href = safeHref(target ?? whole);
        if (!href) continue;
        merge(parseEmphasis(s.slice(last, at), depth));
        out.push({ t: 'link', href, c: label ? parseEmphasis(label, depth + 1) : [{ t: 'text', v: whole }] });
        last = at + whole.length;
    }
    merge(parseEmphasis(s.slice(last), depth));
    return out;
}

const UL = /^\s{0,3}[-*•]\s+(.*)$/;
const OL = /^\s{0,3}(\d{1,3})[.)]\s+(.*)$/;
const QUOTE = /^>\s?(.*)$/;

function parseMarks(text) {
    const blocks = [];
    const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');

    for (const line of lines) {
        const prev = blocks[blocks.length - 1];
        let m;
        if (!line.trim()) {
            if (prev && prev.t !== 'gap') blocks.push({ t: 'gap' });
        } else if ((m = line.match(UL))) {
            if (prev && prev.t === 'ul') prev.items.push(parseInline(m[1]));
            else blocks.push({ t: 'ul', items: [parseInline(m[1])] });
        } else if ((m = line.match(OL))) {
            if (prev && prev.t === 'ol') prev.items.push(parseInline(m[2]));
            else blocks.push({ t: 'ol', start: Number(m[1]), items: [parseInline(m[2])] });
        } else if ((m = line.match(QUOTE))) {
            if (prev && prev.t === 'quote') prev.lines.push(parseInline(m[1]));
            else blocks.push({ t: 'quote', lines: [parseInline(m[1])] });
        } else if (prev && prev.t === 'p') {
            prev.lines.push(parseInline(line));
        } else {
            blocks.push({ t: 'p', lines: [parseInline(line)] });
        }
    }
    if (blocks.length && blocks[blocks.length - 1].t === 'gap') blocks.pop();
    return blocks;
}

const ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (v) => String(v).replace(/[&<>"']/g, (c) => ESC_MAP[c]);

function inlineHtml(nodes) {
    return nodes.map((n) => {
        switch (n.t) {
            case 'text': return esc(n.v);
            case 'code': return `<code>${esc(n.v)}</code>`;
            case 'b': return `<b>${inlineHtml(n.c)}</b>`;
            case 'i': return `<i>${inlineHtml(n.c)}</i>`;
            case 's': return `<s>${inlineHtml(n.c)}</s>`;
            case 'link': return `<a href="${esc(n.href)}">${inlineHtml(n.c)}</a>`;
            default: return '';
        }
    }).join('');
}

/** HTML seguro (tudo escapado) com a formatação das marcas. */
function marksToHtml(text) {
    return parseMarks(text).map((block) => {
        switch (block.t) {
            case 'gap': return '<br>';
            case 'p': return `<div>${block.lines.map(inlineHtml).join('<br>')}</div>`;
            case 'quote': return `<blockquote>${block.lines.map(inlineHtml).join('<br>')}</blockquote>`;
            case 'ul': return `<ul>${block.items.map((item) => `<li>${inlineHtml(item)}</li>`).join('')}</ul>`;
            case 'ol': return `<ol start="${block.start}">${block.items.map((item) => `<li>${inlineHtml(item)}</li>`).join('')}</ol>`;
            default: return '';
        }
    }).join('');
}

module.exports = { parseMarks, marksToHtml, safeHref };
