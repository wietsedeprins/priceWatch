# Operationeel handboek

> Sprint 6. Dagelijkse werking, onderhoud en incidentafhandeling van een productie-installatie
> (zie [FINAL_INSTALLATION.md](FINAL_INSTALLATION.md)). Alle commando's vanuit `/opt/pricewatch`.

## Overzicht

| Wat                      | Wanneer (Europe/Brussels)        | Waar                                     |
| ------------------------ | -------------------------------- | ---------------------------------------- |
| Dagelijkse prijscontrole | 07:00 (per gebruiker instelbaar) | worker, Job Scheduler `daily-check_<id>` |
| Dagrapport (indien aan)  | ± 08:30                          | worker → outbox → notification-worker    |
| Scheduler-synchronisatie | elke 5 min                       | worker (`sync-schedulers`)               |
| Outbox-relay             | elke 5 s                         | worker                                   |
| Outbox-herstel           | elke 10 min                      | worker (`reconcile-outbox`)              |
| Dataretentie             | 03:30                            | worker (`retention`)                     |
| Database-back-up         | 02:15 (cron op de host)          | `infrastructure/backups/backup.sh`       |
| Externe kopie            | 02:45 (cron)                     | rclone/restic                            |
| Monitoring               | elke 10 min (cron)               | `infrastructure/scripts/monitor.sh`      |
| Hersteltest              | maandelijks (cron)               | `infrastructure/backups/restore-test.sh` |

## Dagelijkse controle (5 minuten)

1. Dashboard → **Systeem**: alle componenten "ok", geen mislukte jobs, laatste dagelijkse
   controle vandaag.
2. Geen e-mail van cron (monitor/back-up) ontvangen.
3. Bij twijfel: `docker compose ps` en `infrastructure/scripts/monitor.sh`.

## Logs

Alle containers loggen JSON naar stdout (pino; Caddy-toegangslog in JSON). Docker roteert per
container (10 MB × 5). Geheimen, tokens, wachtwoorden en `Authorization`/`Cookie`-headers worden
niet gelogd.

```bash
docker compose logs -f --since 1h worker
docker compose logs --since 24h api | grep '"level":50'          # fouten (pino level 50)
docker compose logs --since 24h notification-worker | grep -i failed
```

Elk API-antwoord heeft een `x-request-id`; zoek daarop in de API-logs om een fout te volgen.

## Beheertaken (CLI)

API (gebruikers en sleutels):

```bash
docker compose exec -T api node dist/cli.js apikey:list --email jij@jouwdomein.be
docker compose exec -T api node dist/cli.js apikey:revoke --email jij@jouwdomein.be --id <uuid>
read -rs PW && printf '%s' "$PW" | docker compose exec -T api node dist/cli.js user:password --email jij@jouwdomein.be; unset PW
```

Sleutels roteren: nieuwe aanmaken, client aanpassen, oude intrekken (de MCP-server weigert een
ingetrokken sleutel binnen een minuut). Een wachtwoordwijziging trekt alle sessies in.

Worker (discovery, controles, onderhoud):

```bash
docker compose exec -T worker node dist/cli.js schedulers:list
docker compose exec -T worker node dist/cli.js schedulers:sync     # ook onderhoudsschedulers
docker compose exec -T worker node dist/cli.js check <trackedProductId>
docker compose exec -T worker node dist/cli.js retention           # retentie nu uitvoeren
docker compose exec -T worker node dist/cli.js outbox:reconcile    # verloren meldingsjobs opnieuw
docker compose exec -T worker node dist/cli.js feed:list
```

## Dataretentie

De worker verwijdert elke nacht (03:30) gegevens in een eindtoestand die ouder zijn dan de
ingestelde termijn, in batches van 5 000 rijen:

| Gegevens                          | Variabele                          | Standaard  |
| --------------------------------- | ---------------------------------- | ---------- |
| Verlopen/ingetrokken sessies      | `RETENTION_SESSIONS_DAYS`          | 30 dagen   |
| Ingetrokken/verlopen API-sleutels | `RETENTION_API_KEYS_DAYS`          | 90 dagen   |
| Auditlog                          | `RETENTION_AUDIT_DAYS`             | 365 dagen  |
| Leveringslog (SENT/FAILED)        | `RETENTION_NOTIFICATION_LOGS_DAYS` | 180 dagen  |
| Zoekruns + zoekresultaten         | `RETENTION_SEARCH_RUNS_DAYS`       | 90 dagen   |
| Afgeronde prijscontroles          | `RETENTION_PRICE_CHECKS_DAYS`      | 180 dagen  |
| Verwerkte outbox-events           | `RETENTION_OUTBOX_DAYS`            | 30 dagen   |
| Prijshistoriek                    | `RETENTION_PRICE_HISTORY_DAYS`     | 0 = altijd |

Nooit verwijderd: actieve sessies, lopende controles, wachtende leveringen, onverwerkte
outbox-events, producten, aanbiedingen en alerts. De prijshistoriek blijft standaard bewaard
(grafieken en "nieuwe laagste prijs"); een verwijderde zoekrun ontkoppelt enkel de observatie.
`0` schakelt een regel uit. De outbox-termijn moet tussen 7 dagen en de leveringslogtermijn
liggen (de worker weigert anders te starten), zodat een opnieuw gestart event nooit dubbel
verstuurt.

## Back-up en herstel

- `backup.sh`: `pg_dump` (custom format) via de postgres-container, AES-256-versleuteld met
  `BACKUP_PASSPHRASE_FILE`, gecontroleerd met `pg_restore --list` vóór het bewaard wordt,
  SHA-256-checksum ernaast. 14 dagelijkse + 8 wekelijkse (zondag) back-ups.
- `restore-test.sh`: herstelt de nieuwste back-up in `pricewatch_restore_test`, vergelijkt
  aantallen met live en ruimt op. Raakt de live database niet aan. Maandelijks via cron.
- Redis bevat alleen wachtrijen (AOF + RDB-snapshots in volume `redis_data`); PostgreSQL is de
  bron van waarheid. Een Redis-back-up is niet nodig: zie "Redis kwijt" hieronder.

### Volledig herstel

```bash
infrastructure/backups/restore.sh /var/backups/pricewatch/pricewatch-<tijdstip>.dump.enc
```

Het script controleert de checksum, ontsleutelt, vraagt bevestiging (`herstel` typen of
`--yes`), stopt api/web/worker/notification-worker/mcp, herstelt in één transactie (bij een fout
blijft de oude data staan), voert de migraties uit en start alles opnieuw. Van externe opslag:
eerst het bestand én het `.sha256`-bestand terughalen.

### Herstel na een mislukte update

1. `git checkout <vorige-tag>` en `docker compose --profile migrate build`.
2. `infrastructure/backups/restore.sh <back-up van vóór de update> --yes`.
3. `docker compose up -d --wait` en de Systeem-pagina controleren.

## Incidenten

### Een container is "unhealthy" of herstart steeds

```bash
docker compose ps
docker compose logs --tail 200 <service>
docker compose up -d --wait <service>
```

Een app-container die bij het starten stopt met `Invalid environment configuration` heeft een
fout in `.env` (de melding noemt de sleutel, nooit de waarde): corrigeren, `preflight.sh`,
opnieuw starten.

### Database onbereikbaar

De API antwoordt `503 SERVICE_UNAVAILABLE` (zonder verbindingsgegevens), `/api/health` meldt
`database: down`. Lopende prijscontroles falen en worden door BullMQ met backoff opnieuw
geprobeerd (4 pogingen); de dagelijkse fan-out is idempotent per dag. Herstel:

```bash
docker compose logs --tail 100 postgres
docker compose restart postgres && docker compose up -d --wait
```

Schijf vol? `df -h`, oude images (`docker image prune -f`) en back-ups opruimen.

### Redis onbereikbaar of data kwijt

- Tijdens een storing blijven outbox-events in PostgreSQL staan (`lastError` gevuld) en worden
  ze doorgestuurd zodra Redis terug is. De rate limiter van de API laat verkeer door (fail-open).
- Is de Redis-data verloren: de worker herstelt binnen 5 minuten zijn onderhoudsschedulers,
  de sync-job zet alle dagelijkse schedulers terug en `reconcile-outbox` plaatst meldingsjobs van
  de laatste 6 dagen opnieuw. Leveringen zijn idempotent per `deliveryKey`: wat al verstuurd is,
  wordt niet opnieuw verstuurd. Een gemiste dagelijkse controle haal je in via
  het overzicht → "Alles nu controleren" of `POST /api/checks`.

### Worker gecrasht tijdens een controle

BullMQ markeert de job na 5 minuten als "stalled" en een (herstarte) worker neemt hem over met
dezelfde job-id; de productvergrendeling wordt overgenomen en de controle wordt één keer
afgerond (geen dubbele prijzen of alerts).

### Meldingen komen niet aan

Dashboard → **Meldingen** → logboek. `FAILED` met een SMTP-code 5xx = permanent (adres, SPF/DKIM);
4xx of time-outs worden tot 5 keer opnieuw geprobeerd. Push: een toestel met 404/410 wordt
automatisch verwijderd; opnieuw inschakelen op het toestel. "Testmelding sturen" test de keten.

### Een webshop vraagt om te stoppen

Domein toevoegen aan `DISCOVERY_BLOCKED_DOMAINS` in `.env`, daarna
`docker compose up -d worker`. De worker haalt dat domein meteen niet meer op.

### Beveiligingsincident (vermoeden van gelekte sleutel of wachtwoord)

1. API-sleutels intrekken (`apikey:revoke`) en het wachtwoord wijzigen (trekt sessies in).
2. `DB_PASSWORD`/`REDIS_PASSWORD` roteren: nieuwe waarde in `.env`, dan in PostgreSQL
   `docker compose exec postgres psql -U pricewatch -c "ALTER USER pricewatch PASSWORD '<nieuw>'"`
   en `docker compose up -d --wait` (Redis neemt het nieuwe wachtwoord bij het herstarten over).
3. SMTP-wachtwoord bij de provider wijzigen. VAPID-sleutels alleen vervangen als de private
   sleutel gelekt is (alle toestellen moeten push dan opnieuw inschakelen).
4. Auditlog nakijken: `docker compose exec postgres psql -U pricewatch -c "SELECT \"createdAt\", actor, action, \"entityType\" FROM audit_logs ORDER BY \"createdAt\" DESC LIMIT 100"`.

## Onderhoud

| Frequentie   | Taak                                                                           |
| ------------ | ------------------------------------------------------------------------------ |
| Wekelijks    | Systeem-pagina, mislukte jobs, schijfruimte                                    |
| Maandelijks  | Resultaat hersteltest nakijken; `apt upgrade`; image-updates (zie hieronder)   |
| Per kwartaal | API-sleutels en toegang nakijken; externe back-up steekproefsgewijs terughalen |
| Jaarlijks    | SMTP-/zoek-API-sleutels roteren; dit handboek en de checklist herlezen         |

Images zijn vastgepind (`postgres:17.12`, `redis:7.4.12`, `caddy:2.11.9`, `node:22.24.0`).
Updaten = de tag bewust verhogen in `docker-compose.yml` / Dockerfiles, CI laten draaien
(build, E2E, back-up/hersteltest) en uitrollen volgens [FINAL_INSTALLATION.md](FINAL_INSTALLATION.md#9-updates-uitrollen).
Een nieuwe PostgreSQL-hoofdversie vraagt een dump/restore, geen simpele tag-wissel.
