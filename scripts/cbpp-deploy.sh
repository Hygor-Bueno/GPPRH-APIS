#!/usr/bin/env bash
# =============================================================================
# Deploy da CBPP (apuração da CBS no BI): imagem do ETL, primeira carga e api-bipp.
#
#   bash scripts/cbpp-deploy.sh             → SÓ CONFERE (não muda nada)
#   bash scripts/cbpp-deploy.sh --executar  → publica, com ROLLBACK automático
#   cat ~/cbpp-deploy.log
#
# Rodar no 192.168.0.99, com o usuário administrador (vai pedir a senha do sudo
# para reiniciar o agendador das cargas).
#
# O que muda na produção: os containers bipp-etl-agent e api-bipp. O BI fica
# alguns segundos fora na troca. O api-gipp-enterprises, o ws e o api-gpprh NÃO
# são recriados; a tag api-gipp-enterprises:local passa a ser a imagem nova, que
# o interno só usa quando alguém recriá-lo.
#
# Pré-requisitos (a conferência aborta se faltar):
#   - commit do ETL com o pipeline cbpp na main do GitHub
#   - src/modules/bipp/repositories/mysql/bipp-cbpp-app.sql rodado no banco global
# =============================================================================
set -euo pipefail

API_DIR=/home/administrador/Documents/gpprh/api
ETL_DIR=/home/administrador/Documents/gipp-bipp-etl
DATA_DIR=/srv/gipp-analytics/data
ORACLE_DIR=/opt/oracle/instantclient_19_27
API_IMAGE=api-gipp-enterprises:local
API_OLD=api-gipp-enterprises:pre-cbpp
ETL_IMAGE=gipp-bipp-etl:latest
ETL_OLD=gipp-bipp-etl:pre-cbpp
HEALTH=http://127.0.0.1:4012/bipp/health
LOG="$HOME/cbpp-deploy.log"
EXECUTE=0
[ "${1:-}" = "--executar" ] && EXECUTE=1

exec > >(tee "$LOG") 2>&1

abort() { echo; echo "ABORTADO: $*"; exit 1; }
step()  { echo; echo "=== $* ==="; }
health_code() { curl -s -o /dev/null -w '%{http_code}' --max-time 5 "$HEALTH" || true; }

echo "cbpp-deploy — $(date '+%d/%m/%Y %H:%M:%S') — modo: $([ $EXECUTE = 1 ] && echo EXECUTAR || echo SÓ CONFERIR)"

# =============================================================================
step "1. Código"
# =============================================================================
[ -f "$API_DIR/src/modules/bipp/application/cbpp/cbpp.use-cases.js" ] || abort "a API sem o módulo cbpp em $API_DIR"
[ -f "$ETL_DIR/.env" ] || abort "$ETL_DIR/.env não encontrado"
cd "$ETL_DIR"
[ "$(git rev-parse --abbrev-ref HEAD)" = main ] || abort "o ETL não está na branch main"
[ -z "$(git status --porcelain --untracked-files=no)" ] || abort "o ETL tem alterações locais no servidor: $(git status --short --untracked-files=no | tr '\n' ' ')"
git fetch -q origin main || abort "git fetch do ETL falhou"
git cat-file -e origin/main:src/gipp_bipp_etl/pipelines/cbpp/__init__.py 2>/dev/null \
    || abort "a main do GitHub ainda não tem o pipeline cbpp: envie o commit do ETL"
git cat-file -e origin/main:src/gipp_bipp_etl/pipelines/cbpp/receita.py 2>/dev/null \
    || abort "a main do GitHub ainda não tem a captura da Receita: envie o commit do ETL"
git merge-base --is-ancestor HEAD origin/main || abort "o ETL do servidor tem commit que não está no GitHub"
echo "commits do ETL que entram:"
git log --oneline HEAD..origin/main | sed 's/^/  /'

# Receita: só os NOMES das variáveis aparecem aqui, nunca os valores.
receita_env=$(sed -n 's/^RECEITA_AMBIENTE=\([a-z]*\).*/\1/p' .env | tail -1)
case "$receita_env" in
    producao|restrita)
        for name in RECEITA_CNPJ_BASE RECEITA_CLIENT_ID RECEITA_CLIENT_SECRET; do
            grep -qE "^$name=.+" .env || abort "falta $name em $ETL_DIR/.env"
        done
        code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 -d grant_type=client_credentials https://api.receitafederal.gov.br/token || true)
        [ "$code" != 000 ] || abort "o servidor não alcança api.receitafederal.gov.br: libere a saída https"
        echo "Receita: captura LIGADA, ambiente $receita_env" ;;
    *) echo "ATENÇÃO: Receita DESLIGADA (RECEITA_AMBIENTE vazio em $ETL_DIR/.env). A tela dirá que ainda não há consulta." ;;
esac

# Protheus: idem, só os NOMES. Sem PROTHEUS_DB_SERVER a carga segue só com a Consinco.
if grep -qE '^PROTHEUS_DB_SERVER=.+' .env; then
    for name in PROTHEUS_DB_USER PROTHEUS_DB_PASSWORD PROTHEUS_DB_DATABASE; do
        grep -qE "^$name=.+" .env || abort "falta $name em $ETL_DIR/.env"
    done
    echo "Protheus: extração LIGADA"
else
    echo "ATENÇÃO: Protheus DESLIGADO (falta PROTHEUS_DB_SERVER em $ETL_DIR/.env). A tela mostrará só a Consinco."
fi

cd "$API_DIR"
created=$(docker image inspect -f '{{.Created}}' "$API_IMAGE" 2>/dev/null) || abort "imagem $API_IMAGE não encontrada"
docker image inspect "$ETL_IMAGE" >/dev/null 2>&1 || abort "imagem $ETL_IMAGE não encontrada"
echo "imagem atual da API criada em: $created"
echo "commits da API desde então (entram na imagem nova):"
git log --oneline --since="$created" | sed 's/^/  /'
echo "alterações da API sem commit (também entram):"
git status --short | sed 's/^/  /'
echo "Confira as listas: tudo isso entra na imagem."

# =============================================================================
step "2. Serviços e banco (só leitura)"
# =============================================================================
[ "$(health_code)" = 200 ] || abort "o api-bipp não está respondendo: resolva isso antes"
[ "$(docker inspect -f '{{.State.Running}}' bipp-etl-agent 2>/dev/null)" = true ] || abort "o bipp-etl-agent não está rodando"

db_state() {
    docker exec -w /app api-bipp node -e "
const { poolGlobal } = require('/app/src/config/mysql');
(async () => {
  const n = async sql => (await poolGlobal.query(sql))[0].length;
  const app = await n(\"SELECT a.id FROM bipp_apps a JOIN bipp_spaces s ON s.id = a.space_id WHERE a.code = 'cbpp' AND s.code = 'FISCAL'\");
  const load = await n(\"SELECT code FROM bipp_loads WHERE code = 'cbpp'\");
  const perm = await n(\"SELECT id FROM _permissions WHERE code = 'BIPP_SPACE_FISCAL'\");
  const running = await n(\"SELECT id FROM bipp_load_runs WHERE status IN ('queued', 'running')\");
  console.log('RESULT app=' + app + ' load=' + load + ' perm=' + perm + ' running=' + running);
  process.exit(0);
})().catch(e => { console.log('RESULT erro=' + e.message); process.exit(0); });
" 2>/dev/null | grep '^RESULT' || echo "RESULT erro=sem resposta do container"
}
state=$(db_state)
echo "$state"
for item in app=1 load=1 perm=1; do
    echo "$state" | grep -q " $item" || abort "falta $item no banco: rode bipp-cbpp-app.sql no banco global"
done
echo "$state" | grep -q ' running=0$' || abort "há carga do BI rodando ou na fila: espere terminar (tela Cargas)"

if [ $EXECUTE = 0 ]; then
    echo
    echo "RESULTADO: conferência OK. Nada foi alterado."
    echo "Para publicar: bash scripts/cbpp-deploy.sh --executar"
    exit 0
fi

# =============================================================================
step "3. Imagem do ETL"
# =============================================================================
cd "$ETL_DIR"
git merge -q --ff-only origin/main || abort "não consegui atualizar o ETL"
docker tag "$ETL_IMAGE" "$ETL_OLD"
etl_back() { docker tag "$ETL_OLD" "$ETL_IMAGE"; }
docker build -t "$ETL_IMAGE" . || { etl_back; abort "build do ETL falhou; o agendador segue na versão anterior"; }

# =============================================================================
step "4. Carga (até 7 minutos na primeira vez, mais a espera da Receita; só consulta)"
# =============================================================================
docker run --rm --name bipp-etl-cbpp --memory=4g --cpus=2 --env-file "$ETL_DIR/.env" \
    -v /etc/localtime:/etc/localtime:ro -v "$ORACLE_DIR:$ORACLE_DIR:ro" -v "$DATA_DIR:/data" \
    "$ETL_IMAGE" run cbpp \
    || { etl_back; abort "a carga falhou; o agendador e o BI seguem na versão anterior"; }
for api in creditos debitos; do
    folder="$DATA_DIR/raw/receita/cbs/$receita_env/$api"
    [ -z "$receita_env" ] || [ -n "$(find "$folder/files" -name '*.parquet' 2>/dev/null | head -1)" ] \
        || echo "ATENÇÃO: a Receita ainda não entregou $api. Veja as linhas 'receita' acima; a próxima carga retoma."
done
if grep -qE '^PROTHEUS_DB_SERVER=.+' "$ETL_DIR/.env" \
    && [ -z "$(find "$DATA_DIR/raw/mssql/protheus/cbpp/items" -name '*.parquet' -mmin -60 2>/dev/null | head -1)" ]; then
    echo "ATENÇÃO: o Protheus não foi lido nesta carga. Veja o erro nas linhas 'protheus' acima; a Consinco seguiu normal."
fi
[ -f "$DATA_DIR/mart/cbpp/_manifest/cbpp.json" ] || { etl_back; abort "a carga terminou sem publicar o mart cbpp"; }

# =============================================================================
step "5. Imagem da API e teste com os dados novos (o BI continua no ar)"
# =============================================================================
cd "$API_DIR"
docker tag "$API_IMAGE" "$API_OLD"
api_back() { docker tag "$API_OLD" "$API_IMAGE"; }
fail_api() { api_back; etl_back; abort "$*; produção na versão anterior"; }
docker compose build api-gipp-enterprises || fail_api "build da API falhou"
docker run --rm --network none --memory=1g --entrypoint node -w /app \
    -e BIPP_MART_DIR=/data/mart -e BIPP_DUCKDB_MEMORY_LIMIT=512MB \
    -v "$DATA_DIR/mart:/data/mart:ro" "$API_IMAGE" -e "
const db = require('./src/modules/bipp/infrastructure/duckdb-mart.client');
const { CbppUseCases } = require('./src/modules/bipp/application/cbpp/cbpp.use-cases');
const { parseFilters } = require('./src/modules/bipp/application/cbpp/cbpp-filters');
(async () => {
  const uc = new CbppUseCases(db);
  const f = parseFilters({ date_from: '2026-11-01', date_to: '2026-11-30' });
  const s = await uc.getSummary(f);
  const d = await uc.getIssues(f, { rule: 'soda_reduced', source: 'entry', q: 'coca' });
  console.log('nov/2026: ' + s.purchase.notes + ' notas, CBS compras ' + s.purchase.cbs.toFixed(2)
    + ', CBS saídas ' + s.sale.cbs.toFixed(2) + ', ' + s.issues.length + ' apontamentos, ' + d.total.items + ' itens na busca');
  process.exit(s.purchase.notes > 0 && s.sale.cbs > 0 && s.issues.length > 0 && d.rows.length > 0 ? 0 : 1);
})().catch(e => { console.error(e); process.exit(1); });
" || fail_api "a API nova não leu os dados da CBPP"

# =============================================================================
step "6. Troca do api-bipp (alguns segundos fora)"
# =============================================================================
wait_health() { for _ in $(seq 1 30); do [ "$(health_code)" = 200 ] && return 0; sleep 2; done; return 1; }
if ! docker compose up -d --no-deps api-bipp || ! wait_health \
    || ! curl -s --max-time 5 "$HEALTH" | grep -q '"cbpp"'; then
    echo "!!! o api-bipp novo não respondeu com a CBPP — fazendo ROLLBACK"
    api_back; etl_back
    docker compose up -d --no-deps api-bipp || true
    wait_health && echo "BI de volta na versão anterior" || echo "ATENÇÃO: o BI não voltou; veja: docker compose logs --tail 50 api-bipp"
    echo "RESULTADO: ROLLBACK APLICADO. Mande o conteúdo de $LOG."
    exit 1
fi
curl -s --max-time 5 "$HEALTH"; echo

# =============================================================================
step "7. Agendador das cargas"
# =============================================================================
if db_state | grep -q ' running=0$'; then
    sudo systemctl restart bipp-etl-agent || abort "a CBPP está no ar, mas o agendador não reiniciou: sudo systemctl status bipp-etl-agent"
    sleep 5
    [ "$(docker inspect -f '{{.State.Running}}' bipp-etl-agent 2>/dev/null)" = true ] \
        || abort "a CBPP está no ar, mas o agendador não subiu: sudo systemctl status bipp-etl-agent"
    echo "agendador na versão nova"
else
    echo "ATENÇÃO: há carga rodando. Quando ela terminar, rode: sudo systemctl restart bipp-etl-agent"
fi

echo
echo "RESULTADO: OK — ETL, dados e API da CBPP no ar. Falta o front, se ele mudou."
echo "Imagens anteriores: $API_OLD e $ETL_OLD (apague depois de alguns dias)."
