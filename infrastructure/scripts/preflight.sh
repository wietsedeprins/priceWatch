#!/usr/bin/env bash
# PriceWatch OS - production preflight: checks .env before `docker compose up`.
#   infrastructure/scripts/preflight.sh [path/to/.env]
# Exit code 0 = ready (warnings allowed), 1 = blocking problems. Never prints secret values.
set -euo pipefail

ENV_FILE="${1:-.env}"
errors=0
warnings=0
err() { echo "FOUT:   $*"; errors=$((errors + 1)); }
warn() { echo "LET OP: $*"; warnings=$((warnings + 1)); }
ok() { echo "ok:     $*"; }

if [[ ! -f "$ENV_FILE" ]]; then
  echo "FOUT:   $ENV_FILE bestaat niet (kopieer .env.example en vul het in)"
  exit 1
fi

# Read KEY=VALUE lines without executing the file (no `source`: values are data).
declare -A ENV=()
while IFS= read -r line || [[ -n "$line" ]]; do
  [[ "$line" =~ ^[[:space:]]*# || ! "$line" =~ = ]] && continue
  key="${line%%=*}"
  key="${key//[[:space:]]/}"
  value="${line#*=}"
  value="${value%$'\r'}"
  if [[ "$value" =~ ^\"(.*)\"$ || "$value" =~ ^\'(.*)\'$ ]]; then value="${BASH_REMATCH[1]}"; fi
  [[ "$key" =~ ^[A-Z_][A-Z0-9_]*$ ]] && ENV["$key"]="$value"
done <"$ENV_FILE"
get() { echo "${ENV[$1]:-}"; }

# File permissions and Git
perms=$(stat -c '%a' "$ENV_FILE" 2>/dev/null || stat -f '%Lp' "$ENV_FILE")
if [[ "$perms" =~ [0-7][1-7][0-7]$ || "$perms" =~ [0-7][0-7][1-7]$ ]]; then
  warn "$ENV_FILE is leesbaar voor anderen (rechten $perms); gebruik: chmod 600 $ENV_FILE"
else
  ok "$ENV_FILE rechten $perms"
fi
if git -C "$(dirname "$ENV_FILE")" ls-files --error-unmatch "$(basename "$ENV_FILE")" >/dev/null 2>&1; then
  err "$ENV_FILE staat in Git; verwijder het uit de repository en roteer alle secrets"
fi

[[ "$(get NODE_ENV)" == "production" ]] && ok "NODE_ENV=production" || err "NODE_ENV moet 'production' zijn"
[[ "$(get LOG_PRETTY)" == "true" ]] && warn "LOG_PRETTY=true: gebruik JSON-logs in productie"
case "$(get LOG_LEVEL)" in debug | trace) warn "LOG_LEVEL=$(get LOG_LEVEL) logt veel; gebruik info" ;; esac

app_url="$(get APP_URL)"
domain="$(get APP_DOMAIN)"
if [[ ! "$app_url" =~ ^https:// ]]; then
  err "APP_URL moet met https:// beginnen"
elif [[ -n "$domain" && "$app_url" != "https://$domain" && "$app_url" != "https://$domain/" ]]; then
  err "APP_URL ($app_url) hoort https://$domain te zijn"
else
  ok "APP_URL gebruikt HTTPS"
fi
[[ -z "$domain" ]] && err "APP_DOMAIN ontbreekt (Caddy haalt er het certificaat voor op)"

# Passwords end up in connection URLs: long, random and URL-safe.
check_secret() {
  local name="$1" value
  value="$(get "$name")"
  if [[ -z "$value" ]]; then
    err "$name ontbreekt (genereer: openssl rand -hex 32)"
  elif [[ ! "$value" =~ ^[A-Za-z0-9_-]+$ ]]; then
    err "$name mag alleen letters, cijfers, - en _ bevatten (het staat in een URL)"
  elif ((${#value} < 24)); then
    err "$name is te kort (minimaal 24 tekens; genereer: openssl rand -hex 32)"
  elif [[ "$value" =~ (dev|test|change|example|password|pricewatch) ]]; then
    err "$name lijkt een voorbeeld- of ontwikkelwaarde"
  else
    ok "$name is sterk genoeg"
  fi
}
check_secret DB_PASSWORD
check_secret REDIS_PASSWORD
if [[ -n "$(get DB_PASSWORD)" && "$(get DB_PASSWORD)" == "$(get REDIS_PASSWORD)" ]]; then
  err "DB_PASSWORD en REDIS_PASSWORD moeten verschillend zijn"
fi

# Discovery
case "$(get SEARCH_PROVIDER)" in
  mock) err "SEARCH_PROVIDER=mock is enkel voor ontwikkeling" ;;
  brave) [[ -z "$(get SEARCH_API_KEY)" ]] && err "SEARCH_PROVIDER=brave vereist SEARCH_API_KEY" || ok "zoekprovider brave" ;;
  "" | none) ok "geen zoek-API: bekende winkelpagina's en feeds" ;;
  *) err "onbekende SEARCH_PROVIDER '$(get SEARCH_PROVIDER)'" ;;
esac
[[ -z "$(get DISCOVERY_USER_AGENT)" ]] && warn "DISCOVERY_USER_AGENT is leeg: zet een herkenbare User-Agent met contact-URL"

# Notifications
if [[ -z "$(get SMTP_HOST)" ]]; then
  warn "SMTP_HOST is leeg: e-mailmeldingen staan uit"
else
  [[ "$(get SMTP_INSECURE)" == "true" ]] && err "SMTP_INSECURE=true is niet toegestaan in productie"
  [[ -z "$(get SMTP_FROM)" ]] && err "SMTP_FROM ontbreekt"
  ok "SMTP geconfigureerd"
fi
if [[ -n "$(get VAPID_PUBLIC_KEY)" && -n "$(get VAPID_PRIVATE_KEY)" && -n "$(get VAPID_SUBJECT)" ]]; then
  ok "Web Push (VAPID) geconfigureerd"
elif [[ -n "$(get VAPID_PUBLIC_KEY)$(get VAPID_PRIVATE_KEY)$(get VAPID_SUBJECT)" ]]; then
  err "VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY en VAPID_SUBJECT horen samen (alle drie of geen)"
else
  warn "VAPID-sleutels ontbreken: Web Push staat uit"
fi

# MCP
[[ "$(get MCP_REQUIRE_HTTPS)" == "false" ]] && err "MCP_REQUIRE_HTTPS=false is niet toegestaan in productie"
[[ -n "$(get PRICEWATCH_API_KEY)" ]] && warn "PRICEWATCH_API_KEY staat in .env; de HTTP-MCP gebruikt die niet (enkel lokaal STDIO)"

# Backups
if [[ -z "$(get BACKUP_PASSPHRASE_FILE)" ]]; then
  warn "BACKUP_PASSPHRASE_FILE is leeg: back-ups worden niet versleuteld"
elif [[ ! -r "$(get BACKUP_PASSPHRASE_FILE)" ]]; then
  err "BACKUP_PASSPHRASE_FILE ($(get BACKUP_PASSPHRASE_FILE)) is niet leesbaar"
fi

echo
echo "Resultaat: $errors fout(en), $warnings waarschuwing(en)."
((errors == 0))
