#!/usr/bin/env bash
# PriceWatch OS - restore a database backup.
#   infrastructure/backups/restore.sh <backup-file> [--yes] [--target-db NAME]
# Without --target-db the live database is replaced: the app containers are stopped first
# and started again afterwards. With --target-db the backup goes into a separate (new)
# database, e.g. for a restore test; the live stack is not touched.
set -euo pipefail
umask 077
# shellcheck source=lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

file=""
yes=false
target_db=""
while (($#)); do
  case "$1" in
    --yes) yes=true ;;
    --target-db)
      target_db="${2:-}"
      shift
      ;;
    -*) die "onbekende optie $1" ;;
    *) file="$1" ;;
  esac
  shift
done
[[ -n "$file" ]] || die "gebruik: restore.sh <back-upbestand> [--yes] [--target-db NAAM]"
[[ -f "$file" ]] || die "$file bestaat niet"
if [[ -n "$target_db" && ! "$target_db" =~ ^[a-z][a-z0-9_]{0,62}$ ]]; then
  die "ongeldige databasenaam: $target_db"
fi
[[ "$target_db" == "$DB_NAME" ]] && target_db=""

verify_checksum "$file"
# Decrypt once into a private temp file (pg_restore needs a seekable file for --list checks).
work="$(mktemp)"
trap 'rm -f "$work"' EXIT
plain_dump "$file" >"$work"
pg pg_restore --list <"$work" >/dev/null || die "$file is geen geldige PostgreSQL-dump"

APP_SERVICES=(${RESTORE_STOP_SERVICES-api web worker notification-worker mcp})

if [[ -z "$target_db" ]]; then
  if ! $yes; then
    read -r -p "De database '$DB_NAME' wordt VERVANGEN door $file. Typ 'herstel' om door te gaan: " answer
    [[ "$answer" == "herstel" ]] || die "afgebroken"
  fi
  if ((${#APP_SERVICES[@]})); then
    log "App-containers stoppen: ${APP_SERVICES[*]}"
    compose stop "${APP_SERVICES[@]}"
  fi
  log "Herstellen in $DB_NAME (één transactie: bij een fout blijft de oude data staan)"
  pg pg_restore -U "$DB_USER" -d "$DB_NAME" --clean --if-exists --no-owner \
    --single-transaction --exit-on-error <"$work"
  if ((${#APP_SERVICES[@]})); then
    log "Migraties toepassen (een oudere back-up krijgt het huidige schema)"
    compose --profile migrate run --rm migrate || log "LET OP: migratie mislukt; controleer handmatig"
    log "App-containers starten"
    compose up -d "${APP_SERVICES[@]}"
  fi
  log "Klaar. De worker zet geplande taken en verloren meldingsjobs zelf opnieuw klaar."
else
  log "Herstellen in aparte database $target_db"
  pg psql -v ON_ERROR_STOP=1 -U "$DB_USER" -d postgres -q \
    -c "DROP DATABASE IF EXISTS \"$target_db\"" -c "CREATE DATABASE \"$target_db\""
  pg pg_restore -U "$DB_USER" -d "$target_db" --no-owner --single-transaction --exit-on-error <"$work"
  log "Klaar: $target_db"
fi
