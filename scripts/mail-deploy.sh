#!/usr/bin/env bash
# =============================================================================
# Deploy da Fase 2 do e-mail (fila + worker mail-sender + rotas /global/mail).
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
#   - mail-queue.sql e mail-permissions.sql rodados no banco global
#   - MAIL_HOST, MAIL_USER, MAIL_PASSWORD no .env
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
         src/infra/mail/mail.service.js ecosystem.docker.config.js; do
    [ -f "$f" ] || abort "$f não existe — o código da Fase 2 não está nesta pasta"
done
grep -q '"mail-sender"' ecosystem.docker.config.js || abort "mail-sender não está no ecosystem.docker.config.js"
grep -q '"nodemailer": "10.6.1"' package.json || abort "package.json sem nodemailer 10.6.1"
grep -q 'node_modules/nodemailer' package-lock.json || abort "package-lock.json sem nodemailer"
echo "código: OK"

[ -f .env ] || abort ".env não encontrado"
for var in MAIL_HOST MAIL_USER MAIL_PASSWORD; do
    grep -Eq "^${var}=.+" .env || abort "$var não está preenchida no .env"
done
enabled=$(grep -E '^MAIL_ENABLED=' .env | tail -1 | cut -d= -f2- | tr -d '"' || true)
redirect=$(grep -E '^MAIL_REDIRECT_TO=' .env | tail -1 | cut -d= -f2- | tr -d '"' || true)
echo "MAIL_ENABLED=${enabled:-<vazio = desligado>}"
echo "MAIL_REDIRECT_TO=${redirect:-<vazio = envio real>}"
[ -n "$redirect" ] && echo "  → MODO DE TESTE: todo e-mail vai só para $redirect"

# =============================================================================
step "2. Banco (tabela e permissões) — só leitura, pelo container atual"
# =============================================================================
db_check=$(docker exec -w /app "$SERVICE" node -e "
const { poolGlobal } = require('/app/src/config/mysql');
(async () => {
  const [t] = await poolGlobal.query(\"SHOW TABLES LIKE 'mail_queue'\");
  const [p] = await poolGlobal.query(\"SELECT code FROM _permissions WHERE code IN ('MAIL_SEND','MAIL_MANAGE')\");
  console.log('RESULT table=' + t.length + ' perms=' + p.length);
  process.exit(0);
})().catch(e => { console.log('RESULT erro=' + e.message); process.exit(1); });
" 2>/dev/null | grep '^RESULT' || echo "RESULT erro=sem resposta do container")
echo "$db_check"
echo "$db_check" | grep -q 'table=1'  || abort "tabela mail_queue não existe — rode src/modules/global/repositories/mysql/mail-queue.sql no banco global"
echo "$db_check" | grep -q 'perms=2'  || abort "permissões MAIL_SEND/MAIL_MANAGE não existem — rode mail-permissions.sql"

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
echo "GET /global/mail/settings → $before_settings (esperado agora: 404 — rota ainda não existe)"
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
echo "GET /global/mail/settings → 401 OK (rota nova existe e exige login)"

worker=0
for _ in $(seq 1 15); do
    if [ -f "$WORKER_LOG" ] && tail -n +"$((log_lines_before + 1))" "$WORKER_LOG" | grep -q "worker iniciado"; then worker=1; break; fi
    sleep 2
done
[ $worker = 1 ] || rollback "worker mail-sender não registrou início em logs/mail-sender-out.log"
echo "worker mail-sender: iniciado"
tail -n +"$((log_lines_before + 1))" "$WORKER_LOG" | tail -n 3 | sed 's/^/  /' || true
[ -f "$APP_DIR/logs/mail-sender-error.log" ] && tail -n 3 "$APP_DIR/logs/mail-sender-error.log" | sed 's/^/  erro: /' || true

echo
docker exec "$SERVICE" pm2 jlist 2>/dev/null \
    | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{for(const p of JSON.parse(s))console.log("  "+p.name.padEnd(22)+p.pm2_env.status)}catch{console.log("  (pm2 jlist indisponível)")}})' \
    || echo "  (pm2 jlist indisponível)"

echo
echo "RESULTADO: OK — Fase 2 no ar."
echo "Imagem anterior mantida como $ROLLBACK_IMAGE (apague depois de alguns dias: docker image rm $ROLLBACK_IMAGE)."
