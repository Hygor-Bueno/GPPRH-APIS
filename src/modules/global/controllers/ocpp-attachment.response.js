/**
 * @fileoverview Envio de anexo do OCPP (PDF do B.O., anexo de atualização).
 *
 * B.O. tem dados pessoais: sem cache em lugar nenhum, como o atestado do CPPP.
 * `inline` para o navegador abrir o PDF/imagem na aba em vez de baixar. O
 * `sendFile` atende `Range`, então o vídeo toca sem baixar inteiro.
 *
 * @module modules/global/controllers/ocpp-attachment.response
 */

/**
 * @param {import('express').Response} res
 * @param {{absolutePath: string, fileName: string, mimeType: string}} file
 */
function sendAttachment(res, file) {
    res.set('Cache-Control', 'private, no-store');
    res.type(file.mimeType);
    res.set('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(file.fileName || 'anexo')}`);
    return res.sendFile(file.absolutePath, { cacheControl: false });
}

module.exports = { sendAttachment };
