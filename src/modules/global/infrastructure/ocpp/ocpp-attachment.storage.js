/**
 * @fileoverview Anexos do OCPP (PDF do B.O., anexo de atualização) no `_files`.
 *
 * Usa o `FileService` como o resto do monolito — validação por magic bytes,
 * varredura de PDF, deduplicação por hash. Foto (PNG/JPEG) vira WebP; PDF
 * fica como veio; MP4 grande é gravado por streaming.
 *
 * O tipo aceito por rota (B.O. só PDF; atualização PDF, imagem ou MP4) é conferido
 * pelos primeiros bytes ANTES do `save`, para arquivo recusado não ficar
 * gravado em `_files`.
 *
 * ⚠️ O PDF do B.O. tem dados pessoais. A rota genérica `GET /global/files/:fileId`
 *    serve qualquer arquivo a qualquer usuário logado; por isso o módulo `OCPP`
 *    está em `RESTRICTED_MODULES` do `files.controller`, e os anexos só saem
 *    pelas rotas `/ocpp/.../file`, com permissão.
 *
 * @module modules/global/infrastructure/ocpp/ocpp-attachment.storage
 */

const fs = require('fs');
const path = require('path');

const { OcppAttachmentStoragePort } = require('../../application/ocpp/ports/ocpp-external.ports');
const { FileService } = require('../../../../utils/file/file.service');
const { AppError } = require('../../../../errors/app.error');
const { STORAGE_MODULE, OcppErrorCode } = require('../../domain/ocpp/ocpp.enums');
const { sniffAttachment } = require('../../domain/ocpp/ocpp.rules');

const HEAD_BYTES = 16;

/** Primeiros bytes do upload (em memória ou no temporário do multer). */
function readHead(file) {
    if (file.buffer) return file.buffer.subarray(0, HEAD_BYTES);
    const fd = fs.openSync(file.path, 'r');
    try {
        const head = Buffer.alloc(HEAD_BYTES);
        const read = fs.readSync(fd, head, 0, HEAD_BYTES, 0);
        return head.subarray(0, read);
    } finally {
        fs.closeSync(fd);
    }
}

const KIND_LABELS = { pdf: 'PDF', image: 'imagem (JPG, PNG ou WebP)', video: 'vídeo MP4' };

/** "PDF, imagem (...) ou vídeo MP4" — a mensagem acompanha o que a rota aceita. */
function describeKinds(allowed) {
    const labels = allowed.map((kind) => KIND_LABELS[kind]);
    return labels.length > 1 ? `${labels.slice(0, -1).join(', ')} ou ${labels[labels.length - 1]}` : labels[0];
}

class OcppAttachmentStorage extends OcppAttachmentStoragePort {
    async check(file, allowed = ['pdf']) {
        if (!file) throw new AppError('Nenhum arquivo recebido.', 400, { code: OcppErrorCode.FileRequired });

        const kind = sniffAttachment(readHead(file));
        if (kind && allowed.includes(kind)) return;
        const onlyPdf = allowed.length === 1 && allowed[0] === 'pdf';
        const name = file.originalname ? ` (${file.originalname})` : '';
        throw new AppError(
            onlyPdf ? 'O arquivo precisa ser um PDF.' : `O anexo${name} precisa ser ${describeKinds(allowed)}.`,
            400,
            { code: onlyPdf ? OcppErrorCode.FileNotPdf : OcppErrorCode.FileTypeNotAllowed },
        );
    }

    async save(file, userId, allowed = ['pdf']) {
        await this.check(file, allowed);
        const record = await FileService.save(file, STORAGE_MODULE, userId);
        return { fileId: Number(record.id), fileName: record.file_name || file.originalname || null };
    }

    async resolve(fileId) {
        const record = await FileService.findById(Number(fileId));
        return {
            absolutePath: FileService.absolutePath(record),
            fileName: record.file_name || path.basename(record.file_path),
            mimeType: record.file_type,
        };
    }
}

module.exports = { OcppAttachmentStorage };
