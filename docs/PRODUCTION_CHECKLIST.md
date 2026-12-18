# Productiechecklist

> Sprint 6. Af te werken vóór je op PriceWatch OS vertrouwt, en opnieuw na grote wijzigingen.
> Installatie: [FINAL_INSTALLATION.md](FINAL_INSTALLATION.md). Achtergrond: [SECURITY_AUDIT.md](SECURITY_AUDIT.md).
> Vakjes met **(CI)** worden bij elke push automatisch gecontroleerd; de rest doe je op de server.

## 1. Release (code)

- [ ] **(CI)** `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm test` groen
- [ ] **(CI)** `pnpm build` (alle packages + Next.js standalone)
- [ ] **(CI)** `pnpm test:integration` groen (PostgreSQL + Redis + BullMQ, incl. veerkrachttests)
- [ ] **(CI)** Productie-images bouwen, stack start gezond achter Caddy (HTTPS)
- [ ] **(CI)** E2E-tests (Playwright, desktop + mobiel) tegen de productiestack groen
- [ ] **(CI)** Back-up + hersteltest tegen de productiestack groen
- [ ] `pnpm audit` zonder hoge/kritieke kwetsbaarheden
- [ ] Release-tag gezet (`git tag vX.Y.Z`) en alleen getagde code uitrollen

## 2. Server

- [ ] Ubuntu 24.04 LTS, automatische beveiligingsupdates aan
- [ ] SSH alleen met sleutels, root-login uit, fail2ban actief
- [ ] ufw: alleen 22, 80 en 443 (tcp) open
- [ ] Docker Engine + Compose-plugin van docker.com; app-gebruiker in groep `docker`
- [ ] Tijdzone/NTP correct (`timedatectl`: synchronized) — de containers rekenen in UTC,
      de planning in Europe/Brussels
- [ ] Voldoende schijfruimte (≥ 50 % vrij na installatie)

## 3. Configuratie en geheimen

- [ ] `infrastructure/scripts/preflight.sh` zonder fouten
- [ ] `.env` met rechten 600, eigenaar de app-gebruiker, **niet** in Git
- [ ] `DB_PASSWORD` en `REDIS_PASSWORD`: verschillend, willekeurig, ≥ 24 tekens
- [ ] `NODE_ENV=production`, `APP_URL=https://<domein>`, `APP_DOMAIN=<domein>`
- [ ] `SEARCH_PROVIDER` is `none` of `brave` (nooit `mock`); bij `brave` een eigen sleutel
- [ ] `DISCOVERY_USER_AGENT` met contact-URL
- [ ] SMTP met STARTTLS/TLS; SPF en DKIM voor het afzenderdomein in orde
- [ ] VAPID-sleutels gegenereerd en ook buiten de server bewaard
- [ ] Geen `PRICEWATCH_API_KEY` in de productie-`.env`
- [ ] Back-up-passphrase in `/etc/pricewatch/backup.pass` (600) **én** in een wachtwoordmanager

## 4. Stack

- [ ] `docker compose --profile migrate build` en migraties als aparte stap uitgevoerd
- [ ] `docker compose ps`: alle diensten `running (healthy)`
- [ ] `https://<domein>/login` laadt met geldig certificaat; `http://` stuurt door naar `https://`
- [ ] Headers aanwezig: HSTS, `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`,
      CSP `frame-ancestors`; geen `Server`-header
- [ ] `https://<domein>/api/products` geeft 404 (de API is niet publiek)
- [ ] PostgreSQL en Redis niet bereikbaar van buitenaf (`nc -zv <server-ip> 5432` / `6379` faalt)
- [ ] Redis vraagt een wachtwoord (`docker compose exec redis redis-cli ping` → `NOAUTH`)

## 5. Functioneel (acceptatie)

- [ ] Eerste gebruiker aangemaakt (`user:create --admin`), aanmelden werkt, afmelden werkt
- [ ] Product toevoegen via dashboard (acceptatietest 01) en via MCP (02)
- [ ] Limiet van 25 actieve producten wordt geweigerd bij nummer 26 (03)
- [ ] "Controleer nu" levert aanbiedingen of een duidelijke status op; niets verzonnen bij
      onbekende verzending (07)
- [ ] Schedulers zichtbaar (`schedulers:list`): dagelijks 07:00 Europe/Brussels, `retention`,
      `reconcile-outbox`, `sync-schedulers` (08, 09)
- [ ] Testmelding komt aan per e-mail (12) en push op elk toestel (13)
- [ ] Systeem-pagina: alle componenten ok, geen mislukte jobs
- [ ] MCP vanuit Claude met een eigen sleutel; zonder sleutel 401 (17)

## 6. Back-up, herstel en monitoring

- [ ] `infrastructure/backups/backup.sh` maakt een versleuteld bestand + `.sha256` (16)
- [ ] `infrastructure/backups/restore-test.sh` meldt `HERSTELTEST OK` (16)
- [ ] Externe kopie (rclone/restic) werkt en één bestand is van daar teruggehaald
- [ ] Cron: back-up 02:15, externe kopie, monitor elke 10 min, maandelijkse hersteltest; `MAILTO` gezet
- [ ] `infrastructure/scripts/monitor.sh` meldt `ALLES OK`
- [ ] Optioneel: `MONITOR_PING_URL` bij een externe uptime-dienst

## 7. Organisatorisch

- [ ] [OPERATIONS_MANUAL.md](OPERATIONS_MANUAL.md) gelezen; wie reageert op monitor-mails is duidelijk
- [ ] Gebruiksvoorwaarden van gevolgde webshops nagekeken; geblokkeerde domeinen ingesteld
- [ ] Privacy/GDPR: welke persoonsgegevens (e-mail, auditlog, push-endpoints) en hoe lang
      (retentiebeleid) — vastgelegd
- [ ] Vóór meerdere klanten: tenant-gebonden constraints en een herziening van deze checklist

## Go / no-go

**Geen release** als één van deze faalt: prijsdata correct (geen verzonnen prijzen of verzending),
productmatching (verkeerde varianten afgewezen), gebruikersisolatie, notificatie-idempotentie,
back-upherstel.
