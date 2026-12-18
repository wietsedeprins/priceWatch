# Definitieve installatie (productie, Europese VPS)

> Sprint 6. Stap voor stap van een lege VPS naar een werkende PriceWatch OS-installatie.
> Lokale ontwikkeling: zie [DEPLOYMENT.md](DEPLOYMENT.md). Daarna: [PRODUCTION_CHECKLIST.md](PRODUCTION_CHECKLIST.md)
> afwerken en [OPERATIONS_MANUAL.md](OPERATIONS_MANUAL.md) bijhouden.

## 0. Vooraf

| Nodig                 | Opmerking                                                                      |
| --------------------- | ------------------------------------------------------------------------------ |
| VPS in de EU          | 4 vCPU / 8 GB RAM / 160 GB NVMe, Ubuntu Server 24.04 LTS                       |
| Domeinnaam            | A-record (en AAAA bij IPv6) van bv. `prijzen.jouwdomein.be` naar de VPS        |
| SMTP-account          | Poort 587 met STARTTLS (of 465 met TLS); afzenderadres met SPF/DKIM            |
| Externe back-upopslag | Bv. een S3-bucket of opslagbox in de EU, voor versleutelde back-ups            |
| Toegang tot de repo   | Deploy-sleutel (alleen lezen) of persoonlijke token voor de private repository |

Optioneel: een Brave Search API-sleutel (`SEARCH_PROVIDER=brave`) om nieuwe webshops te vinden,
en een uptime-dienst (bv. healthchecks.io) voor `MONITOR_PING_URL`.

## 1. Server voorbereiden

Als root, eenmalig:

```bash
apt update && apt upgrade -y
apt install -y ca-certificates curl git ufw fail2ban unattended-upgrades openssl
adduser --disabled-password --gecos "" pricewatch     # dienstgebruiker
usermod -aG sudo pricewatch
```

SSH: alleen sleutels, geen root-login (`/etc/ssh/sshd_config`: `PasswordAuthentication no`,
`PermitRootLogin no`), daarna `systemctl restart ssh`. Firewall:

```bash
ufw default deny incoming && ufw default allow outgoing
ufw allow OpenSSH && ufw allow 80/tcp && ufw allow 443/tcp
ufw enable
dpkg-reconfigure -plow unattended-upgrades          # automatische beveiligingsupdates
```

Docker Engine + Compose-plugin volgens https://docs.docker.com/engine/install/ubuntu/, daarna
`usermod -aG docker pricewatch`. Docker publiceert poorten buiten ufw om: in deze stack publiceert
alleen Caddy (80/443), dus dat is hier geen probleem. Publiceer nooit PostgreSQL of Redis.

Logrotatie van Docker staat per container in `docker-compose.yml` (json-file 10 MB × 5).

## 2. Code ophalen

Als `pricewatch`:

```bash
sudo mkdir -p /opt/pricewatch && sudo chown pricewatch: /opt/pricewatch
git clone <PRIVATE_REPOSITORY_URL> /opt/pricewatch && cd /opt/pricewatch
git checkout main            # of een release-tag
```

## 3. Configuratie (`.env`)

```bash
cp .env.example .env && chmod 600 .env
openssl rand -hex 32    # → DB_PASSWORD
openssl rand -hex 32    # → REDIS_PASSWORD (een ándere waarde)
npx --yes web-push generate-vapid-keys   # → VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY (eenmalig!)
nano .env
```

Minimaal in te vullen:

| Sleutel                                                             | Waarde                                                     |
| ------------------------------------------------------------------- | ---------------------------------------------------------- |
| `NODE_ENV`                                                          | `production`                                               |
| `LOG_PRETTY`                                                        | `false`                                                    |
| `APP_DOMAIN` / `APP_URL`                                            | `prijzen.jouwdomein.be` / `https://prijzen.jouwdomein.be`  |
| `DB_PASSWORD` / `REDIS_PASSWORD`                                    | twee verschillende `openssl rand -hex 32`-waarden          |
| `DISCOVERY_USER_AGENT`                                              | `PriceWatchBot/1.0 (+https://prijzen.jouwdomein.be/bot)`   |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM` | gegevens van je mailprovider                               |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`            | uit `web-push generate-vapid-keys`; subject `mailto:jij@…` |
| `BACKUP_DIR`                                                        | `/var/backups/pricewatch`                                  |
| `BACKUP_PASSPHRASE_FILE`                                            | `/etc/pricewatch/backup.pass` (zie stap 7)                 |

`DATABASE_URL` en `REDIS_URL` uit `.env` worden in productie genegeerd: `docker-compose.yml`
leidt ze af van de wachtwoorden en de interne servicenamen. Laat `PRICEWATCH_API_KEY` leeg
(alleen voor lokale STDIO-MCP).

Controleer de configuratie (fouten blokkeren, waarschuwingen niet; geheimen worden nooit getoond):

```bash
infrastructure/scripts/preflight.sh
```

## 4. Bouwen, migreren en starten

```bash
docker compose --profile migrate build
docker compose up -d --wait postgres redis
docker compose --profile migrate run --rm migrate     # migraties: altijd een aparte stap
docker compose up -d --wait
docker compose ps                                     # alles "running (healthy)"
```

Caddy haalt bij de eerste aanvraag automatisch een Let's Encrypt-certificaat (poort 80 en 443
moeten bereikbaar zijn en DNS moet kloppen). Controle: `curl -I https://prijzen.jouwdomein.be/login`
→ `200`, met `strict-transport-security` en zonder `server`-header.

## 5. Eerste gebruiker en API-sleutels

Wachtwoord minimaal 12 tekens; via stdin, zodat het niet in de shellgeschiedenis belandt:

```bash
read -rs PW && printf '%s' "$PW" | docker compose exec -T api node dist/cli.js user:create \
  --email jij@jouwdomein.be --name "Jouw naam" --admin; unset PW
```

Aanmelden op `https://prijzen.jouwdomein.be/login`. Een MCP-sleutel per client (laptop, ...):

```bash
docker compose exec -T api node dist/cli.js apikey:create --email jij@jouwdomein.be \
  --name claude-laptop --scopes read,write --expires-days 365
claude mcp add --transport http --scope user pricewatch https://prijzen.jouwdomein.be/mcp \
  --header "Authorization: Bearer pwk_..."
```

## 6. Meldingen controleren

Dashboard → **Meldingen**: kanaal e-mail staat klaar (het accountadres). "Pushmeldingen
inschakelen" op elk toestel (iPhone/iPad: eerst "Zet op beginscherm") en daarna "Testmelding sturen".
De levering staat in het logboek op dezelfde pagina.

## 7. Back-ups

```bash
sudo mkdir -p /etc/pricewatch /var/backups/pricewatch
sudo chown pricewatch: /var/backups/pricewatch
openssl rand -hex 32 | sudo tee /etc/pricewatch/backup.pass >/dev/null
sudo chown pricewatch: /etc/pricewatch/backup.pass && sudo chmod 600 /etc/pricewatch/backup.pass
```

**Bewaar de passphrase ook buiten de server** (wachtwoordmanager): zonder passphrase zijn de
back-ups onbruikbaar. Eerste back-up en hersteltest:

```bash
infrastructure/backups/backup.sh
infrastructure/backups/restore-test.sh
```

Cron voor `pricewatch` (`crontab -e`):

```cron
MAILTO=jij@jouwdomein.be
15 2 * * *   cd /opt/pricewatch && infrastructure/backups/backup.sh >>/var/log/pricewatch/backup.log 2>&1
45 2 * * *   rclone sync /var/backups/pricewatch remote:pricewatch-backups >>/var/log/pricewatch/offsite.log 2>&1
*/10 * * * * cd /opt/pricewatch && infrastructure/scripts/monitor.sh >/dev/null
30 4 1 * *   cd /opt/pricewatch && infrastructure/backups/restore-test.sh >>/var/log/pricewatch/restore-test.log 2>&1
```

(`sudo mkdir -p /var/log/pricewatch && sudo chown pricewatch: /var/log/pricewatch`.) De back-ups
zijn al versleuteld (AES-256) vóór ze de server verlaten; `rclone` (of `restic`) kopieert ze naar
de externe opslag. Bewaarbeleid: 14 dagelijkse en 8 wekelijkse (de zondagse) back-ups.

## 8. Monitoring

- `infrastructure/scripts/monitor.sh` (cron hierboven): containers gezond, API-afhankelijkheden,
  HTTPS en certificaat (≥ 14 dagen), back-up jonger dan 26 uur, schijf < 85 %. Bij een probleem
  stuurt cron de uitvoer naar `MAILTO`. Met `MONITOR_PING_URL` meldt een externe dienst ook als de
  server zelf onbereikbaar is.
- Dashboard → **Systeem**: health, wachtrij, laatste en volgende dagelijkse controle, fouten 24 u.
- Mislukte prijscontroles leveren een systeemmelding (e-mail en push) op.

## 9. Updates uitrollen

```bash
cd /opt/pricewatch
infrastructure/backups/backup.sh                     # altijd eerst een back-up
git fetch && git checkout <nieuwe-tag-of-main> && git pull --ff-only
infrastructure/scripts/preflight.sh
docker compose --profile migrate build
docker compose --profile migrate run --rm migrate
docker compose up -d --wait
docker image prune -f
```

Terugdraaien: vorige tag uitchecken, opnieuw bouwen en starten. Is er een migratie gebeurd die
niet achterwaarts compatibel is, herstel dan de back-up van vóór de update
(zie [OPERATIONS_MANUAL.md](OPERATIONS_MANUAL.md#herstel-na-een-mislukte-update)).

## 10. Afronden

Werk [PRODUCTION_CHECKLIST.md](PRODUCTION_CHECKLIST.md) volledig af vóór je op de meldingen
vertrouwt.
