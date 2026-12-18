# Shared helpers for backup.sh, restore.sh and restore-test.sh (sourced, not executed).
# Settings come from the environment or, for the BACKUP_* keys, from .env (read as data).

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/.env}"

# Read one KEY from .env without executing the file; the environment wins.
env_value() {
  local key="$1" line value
  if [[ -n "${!key:-}" ]]; then
    echo "${!key}"
    return
  fi
  [[ -f "$ENV_FILE" ]] || return 0
  line="$(grep -E "^[[:space:]]*${key}=" "$ENV_FILE" | tail -n 1 || true)"
  [[ -z "$line" ]] && return 0
  value="${line#*=}"
  value="${value%$'\r'}"
  if [[ "$value" =~ ^\"(.*)\"$ || "$value" =~ ^\'(.*)\'$ ]]; then value="${BASH_REMATCH[1]}"; fi
  echo "$value"
}

# docker compose command (override for the dev stack: COMPOSE="docker compose -f docker-compose.dev.yml").
read -r -a COMPOSE_CMD <<<"${COMPOSE:-docker compose}"
compose() { (cd "$ROOT" && "${COMPOSE_CMD[@]}" "$@"); }

DB_NAME="${DB_NAME:-pricewatch}"
DB_USER="${DB_USER:-pricewatch}"
BACKUP_DIR="$(env_value BACKUP_DIR)"
BACKUP_DIR="${BACKUP_DIR:-$ROOT/backups}"
PASSPHRASE_FILE="$(env_value BACKUP_PASSPHRASE_FILE)"

# psql/pg_dump/pg_restore inside the postgres container (no client tools needed on the host,
# the password never appears on a command line: local socket inside the container).
pg() { compose exec -T postgres "$@"; }

log() { echo "[$(date '+%Y-%m-%d %H:%M:%S')] $*" >&2; }
die() {
  log "FOUT: $*"
  exit 1
}

sha256() {
  if command -v sha256sum >/dev/null; then sha256sum "$@"; else shasum -a 256 "$@"; fi
}

# AES-256 with PBKDF2; the passphrase only ever comes from a file (never from argv).
encrypt() { openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -pass "file:$PASSPHRASE_FILE"; }
decrypt() { openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass "file:$PASSPHRASE_FILE"; }

# Write a usable plain dump of a backup file (decrypting if needed) to stdout.
plain_dump() {
  local file="$1"
  if [[ "$file" == *.enc || "$file" == *.enc.partial ]]; then
    [[ -n "$PASSPHRASE_FILE" && -r "$PASSPHRASE_FILE" ]] ||
      die "versleutelde back-up: BACKUP_PASSPHRASE_FILE is nodig"
    decrypt <"$file"
  else
    cat "$file"
  fi
}

verify_checksum() {
  local file="$1"
  if [[ -f "$file.sha256" ]]; then
    (cd "$(dirname "$file")" && sha256 -c "$(basename "$file").sha256" >/dev/null) ||
      die "checksum klopt niet voor $file"
    log "Checksum OK"
  else
    log "LET OP: geen checksumbestand voor $file"
  fi
}

latest_backup() {
  find "$BACKUP_DIR" -maxdepth 1 -type f \( -name 'pricewatch-*.dump' -o -name 'pricewatch-*.dump.enc' \) |
    sort | tail -n 1
}
