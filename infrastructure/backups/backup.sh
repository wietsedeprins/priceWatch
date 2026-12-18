#!/usr/bin/env bash
# PriceWatch OS - database backup (PostgreSQL custom-format dump).
#   infrastructure/backups/backup.sh
# Settings (environment or .env): BACKUP_DIR (default ./backups), BACKUP_KEEP_DAYS (14 daily),
# BACKUP_KEEP_WEEKS (8 weekly: the Sunday backup is also kept in BACKUP_DIR/weekly),
# BACKUP_PASSPHRASE_FILE (optional: AES-256 encryption, recommended for off-site copies).
# Cron (daily 02:15): 15 2 * * * cd /opt/pricewatch && infrastructure/backups/backup.sh >>/var/log/pricewatch-backup.log 2>&1
set -euo pipefail
umask 077
# shellcheck source=lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

KEEP_DAYS="$(env_value BACKUP_KEEP_DAYS)"
KEEP_DAYS="${KEEP_DAYS:-14}"
[[ "$KEEP_DAYS" =~ ^[0-9]+$ ]] || die "BACKUP_KEEP_DAYS moet een getal zijn"
KEEP_WEEKS="$(env_value BACKUP_KEEP_WEEKS)"
KEEP_WEEKS="${KEEP_WEEKS:-8}"
[[ "$KEEP_WEEKS" =~ ^[0-9]+$ ]] || die "BACKUP_KEEP_WEEKS moet een getal zijn"

mkdir -p "$BACKUP_DIR"
stamp="$(date -u '+%Y%m%dT%H%M%SZ')"
target="$BACKUP_DIR/pricewatch-$stamp.dump"
if [[ -n "$PASSPHRASE_FILE" ]]; then target="$target.enc"; fi
tmp="$target.partial"
trap 'rm -f "$tmp"' EXIT

log "Back-up van database $DB_NAME naar $target"
if [[ -n "$PASSPHRASE_FILE" ]]; then
  [[ -r "$PASSPHRASE_FILE" ]] || die "BACKUP_PASSPHRASE_FILE ($PASSPHRASE_FILE) is niet leesbaar"
  pg pg_dump -U "$DB_USER" -d "$DB_NAME" --format=custom --compress=6 --no-owner | encrypt >"$tmp"
else
  pg pg_dump -U "$DB_USER" -d "$DB_NAME" --format=custom --compress=6 --no-owner >"$tmp"
fi

# Verify before keeping it: the dump must be readable by pg_restore (catalogue listing).
tables="$(plain_dump "$tmp" | pg pg_restore --list | grep -c ' TABLE DATA ' || true)"
((tables > 0)) || die "de back-up bevat geen tabellen; niet bewaard"
mv "$tmp" "$target"
trap - EXIT
(cd "$BACKUP_DIR" && sha256 "$(basename "$target")" >"$(basename "$target").sha256")
log "OK: $(du -h "$target" | cut -f1), $tables tabellen, checksum $(basename "$target").sha256"

# Weekly copy (hard link, no extra space) of the Sunday backup, or when forced.
if ((KEEP_WEEKS > 0)) && [[ "$(date -u +%u)" == "7" || -n "${BACKUP_FORCE_WEEKLY:-}" ]]; then
  mkdir -p "$BACKUP_DIR/weekly"
  for f in "$target" "$target.sha256"; do
    ln -f "$f" "$BACKUP_DIR/weekly/" 2>/dev/null || cp -p "$f" "$BACKUP_DIR/weekly/"
  done
  log "Wekelijkse kopie bewaard in $BACKUP_DIR/weekly"
fi
if ((KEEP_WEEKS > 0)) && [[ -d "$BACKUP_DIR/weekly" ]]; then
  find "$BACKUP_DIR/weekly" -maxdepth 1 -type f -name 'pricewatch-*' -mtime +"$((KEEP_WEEKS * 7))" -delete
fi

if ((KEEP_DAYS > 0)); then
  removed="$(find "$BACKUP_DIR" -maxdepth 1 -type f -name 'pricewatch-*' -mtime +"$KEEP_DAYS" -print -delete | wc -l)"
  if ((removed > 0)); then
    log "$removed oude back-upbestanden verwijderd (ouder dan $KEEP_DAYS dagen)"
  fi
fi
echo "$target"
