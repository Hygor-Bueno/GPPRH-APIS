'use strict';

/**
 * @fileoverview Anexos de e-mail no `_files`, pelo `FileService`.
 *
 * Passam pelas mesmas validações do resto do sistema (extensão, magic bytes,
 * varredura de PDF/Office, zip bomb, deduplicação por hash) e ficam em
 * `storage/uploads/MAIL/AAAA/MM/DD/<hash>.<ext>`. O módulo `MAIL` é restrito
 * na rota genérica `/files/:fileId` (`files.controller`): anexo de e-mail
 * pode ser documento de qualquer área.
 *
 * Quem lê de volta é o worker `mail-sender`, no mesmo container (mesmo
 * `./storage` montado).
 *
 * @module modules/global/infrastructure/mail/mail-attachment.storage
 */

const fs = require('fs/promises');

const { AppError } = require('../../../../errors/app.error');
const { FileService } = require('../../../../utils/file/file.service');

/** Nome do módulo em `_files` — também o diretório em `storage/uploads/`. */
const STORAGE_MODULE = 'MAIL';

class MailAttachmentStorage {
    /**
     * @param {{buffer: Buffer, originalname: string, mimetype?: string, size?: number}} file arquivo do multer (memória)
     * @param {number} userId
     * @returns {Promise<{file_id: number, filename: string, size: number, content_type: string|null}>}
     */
    async save(file, userId) {
        const record = await FileService.save(file, STORAGE_MODULE, userId);
        return {
            file_id: Number(record.id),
            filename: file.originalname,
            size: Number(record.file_size ?? file.size ?? file.buffer?.length ?? 0),
            content_type: file.mimetype || null,
        };
    }

    /**
     * Conteúdo do anexo para o envio.
     *
     * @param {{file_id: number, filename: string, content_type?: string|null}} attachment
     * @returns {Promise<{filename: string, content: Buffer, contentType?: string}>}
     */
    async load(attachment) {
        let record;
        try {
            record = await FileService.findById(Number(attachment.file_id));
        } catch (error) {
            if (Number(error?.statusCode) === 404) throw missing(attachment);
            throw error;
        }
        try {
            const content = await fs.readFile(FileService.absolutePath(record));
            const loaded = { filename: attachment.filename, content };
            if (attachment.content_type) loaded.contentType = attachment.content_type;
            return loaded;
        } catch (error) {
            if (error?.code === 'ENOENT') throw missing(attachment);
            throw error;
        }
    }
}

function missing(attachment) {
    return new AppError(`O anexo "${attachment.filename}" não foi encontrado.`, 500, {
        code: 'MAIL_ATTACHMENT_MISSING', details: { file_id: attachment.file_id },
    });
}

module.exports = { MailAttachmentStorage, STORAGE_MODULE };
