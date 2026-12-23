#!/usr/bin/env bash
# =============================================================================
# Deploy do e-mail: Fase 2 (fila + worker mail-sender + rotas /global/mail),
# Fase 4 (recebidos: worker mail-receiver + rotas /global/mail/inbox) e
# Fase 5 (caixas por colaborador: /global/mail/accounts, assinatura, Enviados).
# O recebimento sobe DESLIGADO (MAIL_IMAP_ENABLED) — o worker só avisa no log.
#
# DUAS etapas:
#   bash scripts/mail-deploy.sh             → SÓ CONFERE (não muda nada)
#   bash scripts/mail-deploy.sh --executar  → build + troca + verificação,
#                                             com ROLLBACK automático se falhar
#   cat ~/mail-deploy.log
#
# O que muda na produção: SÓ o container api-gipp-enterprises é recriado
# (`up -d --no-deps`). O build acontece com o container antigo no ar; a troca
# derruba o interno por alguns segundos (o tempo de subir o novo). O
# ws-gipp-enterprises e o api-gpprh NÃO são tocados.
#
# Pré-requisitos (a conferência aborta se faltar):
#   - mail-queue.sql, mail-permissions.sql e mail-inbox.sql rodados no banco global
#     (mail-inbox.sql ANTES deste deploy: a lista de envios já lê replied_at/bounced_at)
#   - mail-accounts.sql rodado (Fase 5: a fila já grava account_id/signature)
#   - mail-accounts-inbox.sql rodado (GIPP-003: a lista de Recebidos lê account_id)
#   - mail-account-events.sql rodado (GIPP-003: histórico de quem é ligado às caixas)
#   - mail-system-account.sql rodado (caixa do sistema no banco: o envio lê is_system)
#   - MAIL_HOST no .env; MAIL_USER e MAIL_PASSWORD só enquanto nenhuma caixa do
#     sistema estiver marcada na tela Caixas
#   - MAIL_ACCOUNTS_KEY no .env (só avisa se faltar: o envio pela caixa do sistema segue)
#
# Rollback manual, se um dia precisar:
#   docker tag api-gipp-enterprises:pre-mail api-gipp-enterprises:local
#   docker compose up -d --no-deps api-gipp-enterprises
# =============================================================================
set -euo pipefail

APP_DIR=/home/administrador/Documents/gpprh/api
SERVICE=api-gipp-enterprises
IMAGE=api-gipp-enterprises:local
ROLLBACK_IMAGE=api-gipp-enterprises:pre-mail
BASE_URL=http://127.0.0.1:4002
LOG="$HOME/mail-deploy.log"
EXECUTE=0
[ "${1:-}" = "--executar" ] && EXECUTE=1

exec > >(tee "$LOG") 2>&1

abort() { echo; echo "ABORTADO: $*"; exit 1; }
step()  { echo; echo "=== $* ==="; }

http_code() { curl -s -o /dev/null -w '%{http_code}' --max-time 5 "$BASE_URL$1" || echo 000; }

echo "mail-deploy — $(date '+%d/%m/%Y %H:%M:%S') — modo: $([ $EXECUTE = 1 ] && echo EXECUTAR || echo SÓ CONFERIR)"
cd "$APP_DIR" || abort "pasta $APP_DIR não existe"

# =============================================================================
step "1. Arquivos e configuração"
# =============================================================================
for f in src/workers/mail-sender.js src/modules/global/mail.routes.js \
         src/infra/mail/mail.service.js ecosystem.docker.config.js \
         src/workers/mail-receiver.js src/infra/mail/mail-imap.client.js \
         src/infra/mail/mail-inbox.parser.js src/infra/mail/mail-credentials.cipher.js \
         src/infra/mail/mail-signature.js src/infra/mail/assets/logo-pegpese-assinatura.png \
         src/infra/mail/assets/assinatura-faixa.png src/infra/mail/assets/assinatura-redes.png; do
    [ -f "$f" ] || abort "$f não existe — o código das Fases 2/4/5 não está nesta pasta"
done
grep -q '"mail-sender"' ecosystem.docker.config.js || abort "mail-sender não está no ecosystem.docker.config.js"
grep -q '"mail-receiver"' ecosystem.docker.config.js || abort "mail-receiver não está no ecosystem.docker.config.js"
for dep in imapflow mailparser; do
    grep -q "\"$dep\":" package.json || abort "package.json sem $dep"
    grep -q "node_modules/$dep\"" package-lock.json || abort "package-lock.json sem $dep"
done
grep -q '"nodemailer": "10.6.1"' package.json || abort "package.json sem nodemailer 10.6.1"
grep -q 'node_modules/nodemailer' package-lock.json || abort "package-lock.json sem nodemailer"
echo "código: OK"

[ -f .env ] || abort ".env não encontrado"
grep -Eq "^MAIL_HOST=.+" .env || abort "MAIL_HOST não está preenchida no .env"
# Usuário e senha: conferidos depois do banco (podem vir da caixa marcada lá).
env_login=1
for var in MAIL_USER MAIL_PASSWORD; do
    grep -Eq "^${var}=.+" .env || env_login=0
done
enabled=$(grep -E '^MAIL_ENABLED=' .env | tail -1 | cut -d= -f2- | tr -d '"' || true)
redirect=$(grep -E '^MAIL_REDIRECT_TO=' .env | tail -1 | cut -d= -f2- | tr -d '"' || true)
echo "MAIL_ENABLED=${enabled:-<vazio = desligado>}"
echo "MAIL_REDIRECT_TO=${redirect:-<vazio = envio real>}"
[ -n "$redirect" ] && echo "  → MODO DE TESTE: todo e-mail vai só para $redirect"
imap=$(grep -E '^MAIL_IMAP_ENABLED=' .env | tail -1 | cut -d= -f2- | tr -d '"' || true)
echo "MAIL_IMAP_ENABLED=${imap:-<vazio = recebimento desligado>}"
imap_accounts=$(grep -E '^MAIL_IMAP_ACCOUNTS_ENABLED=' .env | tail -1 | cut -d= -f2- | sed 's/#.*$//' | tr -d "\"'" || true)
echo "MAIL_IMAP_ACCOUNTS_ENABLED=${imap_accounts:-<vazio = caixas de colaborador não são lidas>}"
# O rollback automático volta para uma imagem que não conhece mail_inbox.account_id
# e mostraria a MAIL_MANAGE o que já tivesse sido copiado das caixas pessoais.
case "$(echo "${imap_accounts:-}" | tr 'A-Z' 'a-z' | tr -d '\r ')" in
    true|1|yes|sim|on)
        docker exec "$SERVICE" test -f /app/src/modules/global/application/mail/mail-accounts-receiver.runner.js \
            || abort "MAIL_IMAP_ACCOUNTS_ENABLED ligada, mas a versão no ar não conhece as caixas: um rollback mostraria mensagens pessoais. Deixe false neste deploy e ligue depois (docs/mail.md)" ;;
esac
# Só o TAMANHO da chave, nunca o valor.
key_len=$(grep -E '^MAIL_ACCOUNTS_KEY=' .env | tail -1 | cut -d= -f2- | tr -d '"' | tr -d '\r' | wc -c || true)
if [ "${key_len:-0}" -le 1 ]; then
    echo "MAIL_ACCOUNTS_KEY=<vazio> — AVISO: caixas por colaborador não aceitam senha até a chave existir"
else
    echo "MAIL_ACCOUNTS_KEY=<definida, $((key_len - 1)) caracteres>"
fi

# =============================================================================
step "2. Banco (tabela e permissões) — só leitura, pelo container atual"
# =============================================================================
db_check=$(docker exec -w /app "$SERVICE" node -e "
const { poolGlobal } = require('/app/src/config/mysql');
(async () => {
  const [t] = await poolGlobal.query(\"SHOW TABLES LIKE 'mail_queue'\");
  const [p] = await poolGlobal.query(\"SELECT code FROM _permissions WHERE code IN ('MAIL_SEND','MAIL_MANAGE')\");
  const [i] = await poolGlobal.query(\"SHOW TABLES LIKE 'mail_inbox%'\");
  const [c] = await poolGlobal.query(\"SELECT COLUMN_NAME, COLUMN_TYPE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mail_queue' AND COLUMN_NAME IN ('status','replied_at','bounced_at')\");
  const bounced = c.some(r => r.COLUMN_NAME === 'status' && String(r.COLUMN_TYPE).includes('bounced'));
  const [a] = await poolGlobal.query(\"SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('mail_accounts','mail_account_users')\");
  const [q] = await poolGlobal.query(\"SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mail_queue' AND COLUMN_NAME IN ('account_id','from_address','from_name','signature','sent_copy')\");
  const [ap] = await poolGlobal.query(\"SELECT code FROM _permissions WHERE code = 'MAIL_ACCOUNTS_MANAGE'\");
  const [rc] = await poolGlobal.query(\"SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mail_queue' AND COLUMN_NAME IN ('reply_inbox_id','in_reply_to','reply_references')\");
  const [ia] = await poolGlobal.query(\"SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mail_inbox' AND COLUMN_NAME = 'account_id'\");
  const [ev] = await poolGlobal.query(\"SHOW TABLES LIKE 'mail_account_events'\");
  const [sc] = await poolGlobal.query(\"SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mail_accounts' AND COLUMN_NAME = 'is_system'\");
  const [se] = await poolGlobal.query(\"SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mail_account_events' AND COLUMN_NAME = 'action' AND COLUMN_TYPE LIKE '%system_set%'\");
  const [sm] = sc.length ? await poolGlobal.query('SELECT id FROM mail_accounts WHERE is_system = 1') : [[]];
  console.log('RESULT table=' + t.length + ' perms=' + p.length + ' inbox=' + i.length + ' cols=' + (c.length - 1) + ' bounced=' + (bounced ? 1 : 0)
    + ' accounts=' + a.length + ' qcols=' + q.length + ' aperm=' + ap.length + ' rcols=' + rc.length + ' iacc=' + ia.length + ' events=' + ev.length
    + ' syscol=' + sc.length + ' sysev=' + se.length + ' sistema=' + (sm.length ? '#' + sm[0].id : 'env'));
  process.exit(0);
})().catch(e => { console.log('RESULT erro=' + e.message); process.exit(1); });
" 2>/dev/null | grep '^RESULT' || echo "RESULT erro=sem resposta do container")
echo "$db_check"
echo "$db_check" | grep -q 'table=1'  || abort "tabela mail_queue não existe — rode src/modules/global/repositories/mysql/mail-queue.sql no banco global"
echo "$db_check" | grep -q 'perms=2'  || abort "permissões MAIL_SEND/MAIL_MANAGE não existem — rode mail-permissions.sql"
echo "$db_check" | grep -q 'inbox=2'  || abort "tabelas mail_inbox/mail_inbox_state não existem — rode src/modules/global/repositories/mysql/mail-inbox.sql no banco global"
echo "$db_check" | grep -q 'cols=2'   || abort "mail_queue sem replied_at/bounced_at — rode o ALTER do mail-inbox.sql"
echo "$db_check" | grep -q 'bounced=1' || abort "mail_queue.status sem 'bounced' — rode o ALTER do mail-inbox.sql"
echo "$db_check" | grep -q 'accounts=2' || abort "tabelas mail_accounts/mail_account_users não existem — rode src/modules/global/repositories/mysql/mail-accounts.sql no banco global"
echo "$db_check" | grep -q 'qcols=5'    || abort "mail_queue sem as colunas da Fase 5 — rode o ALTER do mail-accounts.sql"
echo "$db_check" | grep -q 'aperm=1'    || abort "permissão MAIL_ACCOUNTS_MANAGE não existe — rode o INSERT do mail-accounts.sql"
echo "$db_check" | grep -q 'rcols=3'    || abort "mail_queue sem as colunas de resposta — rode src/modules/global/repositories/mysql/mail-reply.sql no banco global"
echo "$db_check" | grep -q 'iacc=1'     || abort "mail_inbox sem account_id — rode src/modules/global/repositories/mysql/mail-accounts-inbox.sql no banco global"
echo "$db_check" | grep -q 'events=1'   || abort "tabela mail_account_events não existe — rode src/modules/global/repositories/mysql/mail-account-events.sql no banco global"
echo "$db_check" | grep -q 'syscol=1'   || abort "mail_accounts sem is_system — rode src/modules/global/repositories/mysql/mail-system-account.sql no banco global"
echo "$db_check" | grep -q 'sysev=1'    || abort "mail_account_events sem 'system_set' — rode src/modules/global/repositories/mysql/mail-system-account.sql no banco global"
if echo "$db_check" | grep -q 'sistema=env'; then
    [ $env_login = 1 ] || abort "nenhuma caixa do sistema marcada em Caixas, e MAIL_USER/MAIL_PASSWORD não estão no .env"
    echo "caixa do sistema: login do .env (nenhuma marcada na tela Caixas)"
else
    [ "${key_len:-0}" -gt 1 ] || abort "a caixa do sistema vem do banco, mas MAIL_ACCOUNTS_KEY está vazia: a senha não abre"
    echo "caixa do sistema: marcada no banco ($(echo "$db_check" | grep -o 'sistema=#[0-9]*' | cut -d= -f2))"
    # O rollback automático volta para uma imagem que pode só conhecer o login do .env.
    if [ $env_login = 0 ] && ! docker exec "$SERVICE" grep -q is_system /app/src/modules/global/repositories/mysql/mail-accounts.queries.js; then
        abort "MAIL_USER/MAIL_PASSWORD fora do .env, e a versão no ar ainda precisa delas: um rollback ficaria sem enviar"
    fi
fi

# =============================================================================
step "3. O que mais vai junto neste build"
# =============================================================================
created=$(docker image inspect -f '{{.Created}}' "$IMAGE" 2>/dev/null || echo "")
[ -n "$created" ] || abort "imagem $IMAGE não encontrada"
echo "imagem atual criada em: $created"
echo "branch: $(git rev-parse --abbrev-ref HEAD 2>/dev/null || echo '?')"
echo
echo "commits desde a imagem atual (entram no build):"
git log --oneline --since="$created" 2>/dev/null | sed 's/^/  /' || true
echo
echo "alterações não commitadas (entram no build):"
git status --short 2>/dev/null | sed 's/^/  /' || true
echo
echo "⚠️  Confira as listas acima: TUDO isso vai para a produção, não só o e-mail."

# =============================================================================
step "4. Estado atual"
# =============================================================================
before_settings=$(http_code /global/mail/settings)
before_me=$(http_code /global/me)
echo "GET /global/mail/settings → $before_settings (esperado: 401)"
echo "GET /global/mail/inbox    → $(http_code /global/mail/inbox) (esperado agora: 401 ou 400 — rota nova ainda não existe)"
echo "GET /global/me            → $before_me (esperado: 401)"
docker compose ps --format '  {{.Name}}\t{{.State}}' 2>/dev/null || true

if [ $EXECUTE = 0 ]; then
    echo
    echo "RESULTADO: conferência OK. Nada foi alterado."
    echo "Para aplicar: bash scripts/mail-deploy.sh --executar"
    exit 0
fi

# =============================================================================
step "5. Build (o container atual continua no ar)"
# =============================================================================
docker tag "$IMAGE" "$ROLLBACK_IMAGE"
echo "imagem atual guardada como $ROLLBACK_IMAGE"
docker compose build "$SERVICE" || abort "build falhou — produção intocada (o container antigo segue no ar)"

# =============================================================================
step "6. Troca do container (alguns segundos fora)"
# =============================================================================
rollback() {
    echo
    echo "!!! $* — fazendo ROLLBACK"
    docker tag "$ROLLBACK_IMAGE" "$IMAGE"
    docker compose up -d --no-deps "$SERVICE"
    for _ in $(seq 1 30); do
        [ "$(http_code /global/me)" = "401" ] && break
        sleep 2
    done
    echo "depois do rollback: GET /global/me → $(http_code /global/me)"
    echo "RESULTADO: ROLLBACK APLICADO. Mande o conteúdo de $LOG."
    exit 1
}

# ./logs é bind mount de /app/logs: o log sobrevive a deploys. Só vale o que
# for escrito DEPOIS da troca.
WORKER_LOG="$APP_DIR/logs/mail-sender-out.log"
log_lines_before=$( [ -f "$WORKER_LOG" ] && wc -l < "$WORKER_LOG" || echo 0 )
RECEIVER_LOG="$APP_DIR/logs/mail-receiver-out.log"
receiver_lines_before=$( [ -f "$RECEIVER_LOG" ] && wc -l < "$RECEIVER_LOG" || echo 0 )

docker compose up -d --no-deps "$SERVICE" || rollback "up -d falhou"

# =============================================================================
step "7. Verificação"
# =============================================================================
ok=0
for _ in $(seq 1 45); do
    if [ "$(http_code /global/me)" = "401" ] && [ "$(http_code /global/mail/settings)" = "401" ]; then ok=1; break; fi
    sleep 2
done
[ $ok = 1 ] || rollback "API não respondeu como esperado em 90s (me=$(http_code /global/me), mail=$(http_code /global/mail/settings))"
echo "GET /global/me            → 401 OK (API no ar)"
echo "GET /global/mail/settings → 401 OK (rota existe e exige login)"
inbox_code=$(http_code /global/mail/inbox)
[ "$inbox_code" = "401" ] || rollback "GET /global/mail/inbox respondeu $inbox_code (esperado 401)"
echo "GET /global/mail/inbox    → 401 OK (rota nova existe e exige login)"

worker=0
for _ in $(seq 1 15); do
    if [ -f "$WORKER_LOG" ] && tail -n +"$((log_lines_before + 1))" "$WORKER_LOG" | grep -q "worker iniciado"; then worker=1; break; fi
    sleep 2
done
[ $worker = 1 ] || rollback "worker mail-sender não registrou início em logs/mail-sender-out.log"
echo "worker mail-sender: iniciado"
tail -n +"$((log_lines_before + 1))" "$WORKER_LOG" | tail -n 3 | sed 's/^/  /' || true
[ -f "$APP_DIR/logs/mail-sender-error.log" ] && tail -n 3 "$APP_DIR/logs/mail-sender-error.log" | sed 's/^/  erro: /' || true

receiver=0
for _ in $(seq 1 15); do
    if [ -f "$RECEIVER_LOG" ] && tail -n +"$((receiver_lines_before + 1))" "$RECEIVER_LOG" | grep -q "worker iniciado"; then receiver=1; break; fi
    sleep 2
done
[ $receiver = 1 ] || rollback "worker mail-receiver não registrou início em logs/mail-receiver-out.log"
echo "worker mail-receiver: iniciado"
tail -n +"$((receiver_lines_before + 1))" "$RECEIVER_LOG" | tail -n 3 | sed 's/^/  /' || true
[ -f "$APP_DIR/logs/mail-receiver-error.log" ] && tail -n 3 "$APP_DIR/logs/mail-receiver-error.log" | sed 's/^/  erro: /' || true

echo
docker exec "$SERVICE" pm2 jlist 2>/dev/null \
    | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{for(const p of JSON.parse(s))console.log("  "+p.name.padEnd(22)+p.pm2_env.status)}catch{console.log("  (pm2 jlist indisponível)")}})' \
    || echo "  (pm2 jlist indisponível)"

echo
echo "RESULTADO: OK — e-mail (envio + recebidos) no ar."
echo "Imagem anterior mantida como $ROLLBACK_IMAGE (apague depois de alguns dias: docker image rm $ROLLBACK_IMAGE)."
