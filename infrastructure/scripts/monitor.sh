#!/usr/bin/env bash
# PriceWatch OS - host monitoring (cron every 5-15 minutes; exit code 1 = attention needed).
#   infrastructure/scripts/monitor.sh
# Checks: every container running/healthy, API dependencies (database, Redis), the public
# HTTPS endpoint and its certificate, the age of the newest backup and free disk space.
# Optional MONITOR_PING_URL (e.g. a healthchecks.io check): pinged only when all is well,
# so the external service alerts you when the server or this script stops reporting.
# Cron example (cron mails the output on failure when MAILTO is set):
#   */10 * * * * cd /opt/pricewatch && infrastructure/scripts/monitor.sh >/dev/null
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/.env}"
read -r -a COMPOSE_CMD <<<"${COMPOSE:-docker compose}"
compose() { (cd "$ROOT" && "${COMPOSE_CMD[@]}" "$@"); }
env_value() {
  local key="$1" line value
  if [[ -n "${!key:-}" ]]; then
    echo "${!key}"
    return
  fi
  [[ -f "$ENV_FILE" ]] || return 0
  line="$(grep -E "^[[:space:]]*${key}=" "$ENV_FILE" | tail -n 1 || true)"
  value="${line#*=}"
  value="${value%$'\r'}"
  if [[ "$value" =~ ^\"(.*)\"$ || "$value" =~ ^\'(.*)\'$ ]]; then value="${BASH_REMATCH[1]}"; fi
  echo "$value"
}

problems=0
fail() {
  echo "PROBLEEM: $*"
  problems=$((problems + 1))
}
ok() { echo "ok: $*"; }

# 1. Containers
expected=(postgres redis api web worker notification-worker mcp caddy)
status="$(compose ps --format '{{.Service}} {{.State}} {{.Health}}' 2>/dev/null)"
for svc in "${expected[@]}"; do
  line="$(grep -E "^$svc " <<<"$status" || true)"
  if [[ -z "$line" ]]; then
    fail "container $svc draait niet"
  elif [[ "$line" != *" running"* ]]; then
    fail "container $svc: ${line#"$svc "}"
  elif [[ "$line" == *"unhealthy"* || "$line" == *"starting"* ]]; then
    fail "container $svc: ${line#"$svc "}"
  fi
done
((problems == 0)) && ok "alle containers draaien"

# 2. API dependencies (from inside the network; the API is not public)
health="$(compose exec -T api wget -qO- http://127.0.0.1:3001/api/health 2>/dev/null || true)"
if [[ "$health" == *'"status":"ok"'* ]]; then
  ok "API: database en Redis bereikbaar"
else
  fail "API-health: ${health:-geen antwoord}"
fi

# 3. Public HTTPS endpoint and certificate
domain="$(env_value APP_DOMAIN)"
if [[ -n "$domain" && "$domain" != "localhost" ]]; then
  code="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 10 "https://$domain/api/health" || echo 000)"
  [[ "$code" == "200" ]] && ok "https://$domain bereikbaar" || fail "https://$domain/api/health gaf HTTP $code"
  end="$(echo | openssl s_client -servername "$domain" -connect "$domain:443" 2>/dev/null |
    openssl x509 -noout -enddate 2>/dev/null | cut -d= -f2)"
  if [[ -n "$end" ]]; then
    days=$((($(date -d "$end" +%s 2>/dev/null || date -j -f '%b %d %T %Y %Z' "$end" +%s) - $(date +%s)) / 86400))
    ((days >= 14)) && ok "certificaat nog $days dagen geldig" || fail "certificaat verloopt over $days dagen"
  else
    fail "certificaat van $domain niet leesbaar"
  fi
fi

# 4. Backups
backup_dir="$(env_value BACKUP_DIR)"
backup_dir="${backup_dir:-$ROOT/backups}"
max_age_h="$(env_value BACKUP_MAX_AGE_HOURS)"
max_age_h="${max_age_h:-26}"
newest="$(find "$backup_dir" -maxdepth 1 -type f -name 'pricewatch-*.dump*' ! -name '*.sha256' ! -name '*.partial' 2>/dev/null | sort | tail -n 1)"
if [[ -z "$newest" ]]; then
  fail "geen back-up gevonden in $backup_dir"
else
  age_h=$((($(date +%s) - $(stat -c %Y "$newest" 2>/dev/null || stat -f %m "$newest")) / 3600))
  ((age_h <= max_age_h)) && ok "laatste back-up $age_h uur oud" || fail "laatste back-up is $age_h uur oud ($newest)"
fi

# 5. Disk space
used="$(df -P "$ROOT" | awk 'NR==2 {gsub("%", "", $5); print $5}')"
max_used="$(env_value MONITOR_DISK_MAX_PERCENT)"
max_used="${max_used:-85}"
((used < max_used)) && ok "schijf $used% gebruikt" || fail "schijf $used% vol (grens $max_used%)"

if ((problems == 0)); then
  ping_url="$(env_value MONITOR_PING_URL)"
  [[ -n "$ping_url" ]] && curl -fsS -m 10 --retry 3 -o /dev/null "$ping_url" || true
  echo "ALLES OK"
  exit 0
fi
echo "$problems probleem/problemen"
exit 1
