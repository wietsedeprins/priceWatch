#!/usr/bin/env bash
# PriceWatch OS - production Docker stack for the E2E tests (separate compose project,
# own volumes and random secrets; only Caddy listens, on 80/443 of this machine).
#   bash tests/e2e/stack.sh up      build, migrate, start, seed (writes .env.e2e + .state.json)
#   bash tests/e2e/stack.sh down    stop and delete the stack including its volumes
# SKIP_BUILD=1 reuses existing images (pricewatch-e2e-<service>).
set -euo pipefail

E2E_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$E2E_DIR/../.." && pwd)"
ENV_FILE="$E2E_DIR/.env.e2e"
STATE_FILE="$E2E_DIR/.state.json"
export COMPOSE_PROJECT_NAME="${COMPOSE_PROJECT_NAME:-pricewatch-e2e}"
export PRICEWATCH_ENV_FILE="$ENV_FILE"
compose() { docker compose --env-file "$ENV_FILE" -f "$ROOT/docker-compose.yml" "$@"; }
log() { echo "[e2e] $*" >&2; }

EMAIL="e2e-admin@example.test"
TRACKED_ID="e2e00000-0000-4000-8000-000000000010"

write_env() {
  umask 077
  {
    grep -vE '^(NODE_ENV|LOG_PRETTY|LOG_LEVEL|APP_URL|APP_DOMAIN|DB_PASSWORD|REDIS_PASSWORD|SEARCH_PROVIDER|RATE_LIMIT_LOGIN_MAX|DISCOVERY_USER_AGENT|VAPID_PUBLIC_KEY|VAPID_PRIVATE_KEY|VAPID_SUBJECT)=' \
      "$ROOT/.env.example"
    echo "NODE_ENV=production"
    echo "LOG_PRETTY=false"
    echo "LOG_LEVEL=warn"
    echo "APP_URL=https://localhost"
    echo "APP_DOMAIN=localhost"
    echo "DB_PASSWORD=$(openssl rand -hex 24)"
    echo "REDIS_PASSWORD=$(openssl rand -hex 24)"
    echo "SEARCH_PROVIDER=none"
    echo "RATE_LIMIT_LOGIN_MAX=30"
    echo "DISCOVERY_USER_AGENT=PriceWatchBot/e2e (+https://localhost/bot)"
    # Fresh VAPID key pair (P-256) so the notification worker runs with push configured.
    node -e '
      const { generateKeyPairSync } = require("node:crypto");
      const jwk = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ format: "jwk" });
      const pub = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, "base64url"), Buffer.from(jwk.y, "base64url")]);
      console.log(`VAPID_PUBLIC_KEY=${pub.toString("base64url")}\nVAPID_PRIVATE_KEY=${jwk.d}`);'
    echo "VAPID_SUBJECT=mailto:e2e@example.test"
  } >"$ENV_FILE"
}

up() {
  [[ -f "$ENV_FILE" ]] || write_env
  if [[ -z "${SKIP_BUILD:-}" ]]; then
    log "Images bouwen"
    compose --profile migrate build
  fi
  log "PostgreSQL en Redis starten"
  compose up -d --wait postgres redis
  log "Migraties (aparte deploystap)"
  compose --profile migrate run --rm migrate
  log "Stack starten"
  compose up -d --wait
  seed
}

seed() {
  local password key_json key user_id
  password="$(openssl rand -hex 16)"
  log "Gebruiker en MCP-sleutel aanmaken"
  user_id="$(compose exec -T -e PRICEWATCH_PASSWORD="$password" api \
    node dist/cli.js user:create --email "$EMAIL" --name "E2E Admin" --admin |
    node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).id))')"
  key_json="$(compose exec -T api node dist/cli.js apikey:create --email "$EMAIL" --name e2e-mcp --scopes read,write 2>/dev/null)"
  key="$(node -e 'console.log(JSON.parse(process.argv[1]).key)' "$key_json")"
  log "Demodata laden"
  compose exec -T postgres psql -q -U pricewatch -d pricewatch -v user_id="$user_id" <"$E2E_DIR/seed.sql"
  umask 077
  node -e 'require("fs").writeFileSync(process.argv[1], JSON.stringify({email:process.argv[2],password:process.argv[3],mcpKey:process.argv[4],trackedProductId:process.argv[5]},null,2))' \
    "$STATE_FILE" "$EMAIL" "$password" "$key" "$TRACKED_ID"
  log "Klaar: https://localhost ($EMAIL)"
}

down() {
  if [[ -f "$ENV_FILE" ]]; then compose --profile migrate down -v --remove-orphans; fi
  rm -f "$ENV_FILE" "$STATE_FILE"
}

case "${1:-up}" in
  up) up ;;
  seed) seed ;;
  down) down ;;
  *)
    echo "gebruik: stack.sh up|seed|down" >&2
    exit 2
    ;;
esac
