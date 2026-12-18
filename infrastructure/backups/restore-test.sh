#!/usr/bin/env bash
# PriceWatch OS - restore test: restores the newest (or given) backup into a scratch
# database, compares row counts with the live database and checks the migration state.
# Safe on production: the live database is only read.  Run monthly (see OPERATIONS_MANUAL.md).
#   infrastructure/backups/restore-test.sh [backup-file]
set -euo pipefail
# shellcheck source=lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

file="${1:-$(latest_backup)}"
[[ -n "$file" && -f "$file" ]] || die "geen back-up gevonden in $BACKUP_DIR"
scratch="${DB_NAME}_restore_test"
cleanup() { pg psql -U "$DB_USER" -d postgres -q -c "DROP DATABASE IF EXISTS \"$scratch\"" >/dev/null 2>&1 || true; }
trap cleanup EXIT

log "Hersteltest met $file"
"$(dirname "${BASH_SOURCE[0]}")/restore.sh" "$file" --target-db "$scratch"

count() {
  pg psql -U "$DB_USER" -d "$1" -At -v ON_ERROR_STOP=1 -c "
    SELECT string_agg(t || '=' || n, ' ' ORDER BY t) FROM (
      SELECT 'users' t, count(*) n FROM users UNION ALL
      SELECT 'tracked_products', count(*) FROM tracked_products UNION ALL
      SELECT 'product_offers', count(*) FROM product_offers UNION ALL
      SELECT 'price_observations', count(*) FROM price_observations UNION ALL
      SELECT 'alerts', count(*) FROM alerts UNION ALL
      SELECT 'migrations', count(*) FROM _prisma_migrations WHERE finished_at IS NOT NULL
    ) c"
}
restored="$(count "$scratch")"
live="$(count "$DB_NAME")"
log "Hersteld: $restored"
log "Live:     $live"
[[ "$restored" == *"users="* && "$restored" != *"migrations=0"* ]] || die "herstelde database is onvolledig"
# The live database may have grown since the backup; it must not have fewer migrations.
restored_migrations="${restored##*migrations=}"
live_migrations="${live##*migrations=}"
restored_migrations="${restored_migrations%% *}"
live_migrations="${live_migrations%% *}"
((restored_migrations <= live_migrations)) || die "back-up heeft meer migraties dan live"
log "HERSTELTEST OK"
