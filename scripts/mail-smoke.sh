#!/usr/bin/env bash
# =============================================================================
# Smoke test do envio de e-mail (Fase 1) — NÃO toca nos containers de produção.
#
# Roda `scripts/mail-smoke.js` num container descartável `node:22-bookworm-slim`
# (--rm), com só o necessário montado em SOMENTE LEITURA. Não faz build, não
# reinicia nada. Confere no fim que o api-gipp-enterprises continua o mesmo
# processo de antes (mesmo StartedAt).
#
# Uso, no servidor 192.168.0.99:
#   cd /home/administrador/Documents/gpprh/api
#   bash scripts/mail-smoke.sh                    # rede + login, NÃO envia
#   bash scripts/mail-smoke.sh voce@empresa.com   # rede + login + 1 e-mail
#   bash scripts/mail-smoke.sh --imap             # rede + login + login IMAP (Fase 4)
#                                                 # (pasta aberta SÓ PARA LEITURA)
#   cat ~/mail-smoke.log
#
# Antes: as variáveis MAIL_* precisam estar no .env (ver .env.example).
# Deixe MAIL_ENABLED=false no .env — o smoke liga o envio só no processo dele.
# =============================================================================
set -euo pipefail

APP_DIR=/home/administrador/Documents/gpprh/api
PROD_CONTAINER=api-gipp-enterprises
IMAGE=node:22-bookworm-slim
NODEMAILER_VERSION=10.6.1
LOG="$HOME/mail-smoke.log"
TO=""
IMAP=0
for arg in "$@"; do
    case "$arg" in
        --imap) IMAP=1 ;;
        *)      TO="$arg" ;;
    esac
done

exec > >(tee "$LOG") 2>&1

abort() { echo "ABORTADO: $*"; exit 1; }

echo "=== mail-smoke — $(date '+%d/%m/%Y %H:%M:%S') ==="

cd "$APP_DIR" || abort "pasta $APP_DIR não existe"

# --- Travas --------------------------------------------------------------------
[ -f .env ] || abort ".env não encontrado em $APP_DIR"

for var in MAIL_HOST MAIL_USER MAIL_PASSWORD; do
    grep -Eq "^${var}=.+" .env || abort "$var não está preenchida no .env (só o nome importa aqui; o valor não é exibido). Se a caixa do sistema já vem do banco, use 'Testar' na tela Caixas"
done

[ -f src/infra/mail/mail.service.js ] || abort "src/infra/mail/mail.service.js não existe — o código da Fase 1 não está nesta pasta"
[ -f scripts/mail-smoke.js ]          || abort "scripts/mail-smoke.js não existe"
[ -f node_modules/nodemailer/package.json ] || abort "node_modules/nodemailer não instalado nesta pasta"

installed=$(grep -m1 '"version"' node_modules/nodemailer/package.json | sed -E 's/.*"([0-9.]+)".*/\1/')
[ "$installed" = "$NODEMAILER_VERSION" ] || abort "nodemailer instalado é $installed, esperado $NODEMAILER_VERSION"

if [ "$IMAP" = 1 ]; then
    [ -f src/infra/mail/mail-imap.client.js ]    || abort "src/infra/mail/mail-imap.client.js não existe — o código da Fase 4 não está nesta pasta"
    [ -f node_modules/imapflow/package.json ]    || abort "node_modules/imapflow não instalado nesta pasta"
fi

if [ -n "$TO" ] && ! [[ "$TO" =~ ^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$ ]]; then
    abort "destinatário inválido: $TO"
fi

command -v docker >/dev/null || abort "docker não encontrado"

# --- Foto da produção ANTES ----------------------------------------------------
prod_before=$(docker inspect -f '{{.State.StartedAt}} {{.State.Status}}' "$PROD_CONTAINER" 2>/dev/null || echo "ausente")
echo "Produção antes ($PROD_CONTAINER): $prod_before"

# --- Execução ------------------------------------------------------------------
docker image inspect "$IMAGE" >/dev/null 2>&1 || docker pull "$IMAGE"

args=()
[ -n "$TO" ] && args+=("--to=$TO")
[ "$IMAP" = 1 ] && args+=("--imap")

echo
echo "--- saída do smoke ---"
set +e
docker run --rm --name mail-smoke \
    -v "$APP_DIR/.env:/app/.env:ro" \
    -v "$APP_DIR/package.json:/app/package.json:ro" \
    -v "$APP_DIR/src:/app/src:ro" \
    -v "$APP_DIR/scripts:/app/scripts:ro" \
    -v "$APP_DIR/node_modules:/app/node_modules:ro" \
    -w /app \
    "$IMAGE" node scripts/mail-smoke.js "${args[@]}"
status=$?
set -e
echo "--- fim da saída (código $status) ---"
echo

# --- Foto da produção DEPOIS ---------------------------------------------------
prod_after=$(docker inspect -f '{{.State.StartedAt}} {{.State.Status}}' "$PROD_CONTAINER" 2>/dev/null || echo "ausente")
echo "Produção depois ($PROD_CONTAINER): $prod_after"
if [ "$prod_before" = "$prod_after" ]; then
    echo "Produção intocada: OK"
else
    echo "ATENÇÃO: o estado do $PROD_CONTAINER mudou durante o teste — verifique (este script não reinicia nada)."
fi

if [ "$status" -eq 0 ]; then
    echo "RESULTADO: OK"
else
    echo "RESULTADO: FALHOU (código $status) — mande o conteúdo de $LOG"
fi
exit "$status"
