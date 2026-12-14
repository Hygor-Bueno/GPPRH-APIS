/**
 * Migração one-time (2026-12-09): análises do ACPP de antes do FileService.
 *
 * Até 2026-12-08 o worker gravava planilha e PDF direto numa pasta
 * (`storage/acpp/reports/acpp-report-NNNNNN.{xlsx,pdf}`) e a fila guardava só
 * o nome. Agora os arquivos vão para `_files` (módulo ACPP) e a fila guarda
 * `xlsx_file_id` / `pdf_file_id`. Este script pega as análises prontas que
 * ainda não têm os ids, lê os arquivos da pasta indicada, grava pelo
 * `FileService` (com as mesmas validações de qualquer arquivo) e preenche os
 * ids. Não apaga nada: nem a pasta antiga, nem as colunas antigas.
 *
 * Pré-requisito: `src/modules/global/repositories/mysql/acpp-reports-file-service.sql`
 * já rodado (colunas novas) e o código novo no container (`docker compose build`).
 *
 * Uso, no servidor (192.168.0.99), em /home/administrador/Documents/gpprh/api.
 * `scripts/` não entra na imagem, por isso o `-v`; a pasta antiga entra só
 * para leitura. A análise #1 está na pasta do antigo container de teste:
 *
 *   docker compose run --rm --no-deps \
 *     -v "$PWD/scripts:/app/scripts:ro" \
 *     -v "$PWD/../api-acpp/storage/acpp/reports:/acpp-legacy:ro" \
 *     api-gipp-enterprises node scripts/acpp-migrate-report-files.js --from=/acpp-legacy
 *
 *   (sem `--apply` só lista o que faria; repita com `--apply` para gravar)
 *
 * Flags:
 *   --from=<pasta>  onde estão os acpp-report-NNNNNN.{xlsx,pdf} (obrigatório)
 *   --apply         grava de verdade; sem ela, só simula
 */

'use strict';

require('dotenv').config();

const fs = require('fs');
const path = require('path');

const { poolGlobal } = require('../src/config/mysql');
const { MysqlReportJobRepository } = require('../src/modules/global/infrastructure/acpp/mysql-report-job.repository');
const { AcppReportFileStorage } = require('../src/modules/global/infrastructure/acpp/report/acpp-report-file.storage');

const MIME = {
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    pdf: 'application/pdf',
};

const args = process.argv.slice(2);
const APPLY = args.includes('--apply');
const FROM = (args.find(a => a.startsWith('--from=')) || '').slice('--from='.length);

async function main() {
    if (!FROM) throw new Error('informe a pasta dos arquivos antigos: --from=<pasta>');
    if (!fs.existsSync(FROM)) throw new Error(`pasta não encontrada: ${FROM}`);

    const repository = new MysqlReportJobRepository();
    const storage = new AcppReportFileStorage();
    const rows = await repository.listLegacyFiles();

    console.log(`${APPLY ? 'APLICANDO' : 'SIMULAÇÃO (use --apply para gravar)'} — ${rows.length} análise(s) sem _files, lendo de ${FROM}`);
    let migrated = 0;
    let missing = 0;

    for (const row of rows) {
        const id = Number(row.id);
        // Só o nome: `basename` impede um valor do banco de sair da pasta.
        const files = {
            xlsx: path.join(FROM, path.basename(String(row.xlsx_file))),
            pdf: path.join(FROM, path.basename(String(row.pdf_file))),
        };
        const absent = Object.values(files).filter(p => !fs.existsSync(p));
        if (absent.length) {
            missing += 1;
            console.log(`  #${id}: FALTA ${absent.join(', ')} — pulei (gere a análise de novo)`);
            continue;
        }

        const sizes = Object.entries(files).map(([ext, p]) => `${ext} ${Math.round(fs.statSync(p).size / 1024)} KB`).join(', ');
        if (!APPLY) {
            console.log(`  #${id}: migraria (${sizes})`);
            continue;
        }

        const ids = {};
        for (const ext of ['xlsx', 'pdf']) {
            const saved = await storage.save({
                buffer: fs.readFileSync(files[ext]),
                fileName: path.basename(files[ext]),
                mimeType: MIME[ext],
            }, Number(row.requested_by));
            ids[ext] = saved.fileId;
        }
        const updated = await repository.setFileIds(id, ids.xlsx, ids.pdf);
        if (updated) migrated += 1;
        console.log(`  #${id}: ${updated ? 'migrada' : 'NÃO atualizada (alguém preencheu antes?)'} — xlsx_file_id=${ids.xlsx}, pdf_file_id=${ids.pdf} (${sizes})`);
    }

    console.log(`Fim: ${APPLY ? `${migrated} migrada(s)` : 'nada gravado'}, ${missing} sem arquivo.`);
}

main()
    .catch((error) => {
        console.error('Falhou:', error.message);
        process.exitCode = 1;
    })
    .finally(() => poolGlobal.end().catch(() => {}));
