# Security

> Afgeleid uit spec §5, §6, §7 en §11. Wordt in Sprint 6 uitgebreid tot `SECURITY_AUDIT.md`.

## Principes

- Secrets nooit in Git of frontend: `.env`, API-sleutels, SMTP-wachtwoord, VAPID private key.
- Sterke, unieke wachtwoorden; toegang beperken.
- Strikte gebruikersisolatie op elke query (`userId`), ook via MCP.
- Zod-validatie op alle externe invoer (API, MCP, provider-responses).
- Rate limiting op API, MCP en per webshopdomein (discovery).
- Auditlog van belangrijke mutaties.
- Geen CAPTCHA- of authenticatieomzeiling; respecteer robots-beleid en websitevoorwaarden.

## Authenticatie en autorisatie (Sprint 1)

- Wachtwoorden: scrypt (N=2^17, r=8, p=1, 16-byte salt), parameters in de hash opgeslagen;
  minimaal 12 tekens. Login heeft constante timing voor onbekende e-mailadressen
  (dummy-hash) en dezelfde foutmelding voor elk falen.
- Tokens: 256 bit willekeurig (`pws_` sessie, `pwk_` API-sleutel); alleen de SHA-256-hash
  wordt opgeslagen. Een API-sleutel wordt eenmalig getoond.
- Scopes `read` / `write` / `admin`; sessies hebben alle scopes, de MCP-sleutel standaard
  `read,write`. API-sleutels kunnen vervallen en ingetrokken worden (roteren = nieuwe
  aanmaken, oude intrekken). Inactieve gebruikers verliezen meteen alle toegang.
- Wachtwoordwijziging (CLI) trekt alle sessies in.
- Isolatie: elke query op persoonlijke data filtert op `userId`; vreemde resources geven 404.
  Integratietests controleren dit voor elk endpoint.
- Productlimiet: API-check + databasetrigger met advisory lock (ook bij gelijktijdige requests).
- Rate limiting (Redis-store): 300 req/min per IP, 10 loginpogingen/min per IP. Fail-open bij Redis-uitval.
- Auditlog in dezelfde transactie als elke mutatie (inclusief login, mislukte login, sleutelbeheer).
- Logs bevatten geen tokens of wachtwoorden (pino-redactie; request-headers worden niet gelogd).

## Netwerk

- Alleen poorten 80 en 443 publiek openen; SSH beperken tot vertrouwde toegang (ufw, fail2ban).
- PostgreSQL en Redis uitsluitend op het interne Docker-netwerk.
- API niet rechtstreeks publiek aanbieden.
- MCP uitsluitend via HTTPS en geauthenticeerd (Origin/Host-validatie).
- Caddy-headers: `X-Content-Type-Options nosniff`, `Referrer-Policy strict-origin-when-cross-origin`, `-Server`.
- Gebruik versies en images die gecontroleerd en bewust geüpdatet worden (pinnen).

## Containers

- Non-root gebruikers, resource limits, health checks.
- Migraties als afzonderlijke deploystap.

## Web Push

- VAPID private key blijft uitsluitend op de server.
- Subscription-endpoints beschermen tegen CSRF en eigenaarschap controleren.
- Ongeldige subscriptions opruimen; payloads minimaal houden.

## Checklist vóór productie

- [ ] Zoekprovider configureerbaar (zonder API-toegang enkel mockdata lokaal).
- [x] Eén consistente, gepinde Prisma-versie.
- [ ] Outbox-events en alertcreatie transactioneel.
- [ ] Notificatieleveringen met unieke idempotentiesleutels.
- [ ] API-sleutels en VAPID private key nooit in Git of frontend.
- [x] Productlimiet in backend en database-/transactielogica afgedwongen.
- [ ] Tenant-gebonden constraints vóór meerdere klanten worden toegelaten.
- [ ] Webshoptoegang, privacy, gebruiksvoorwaarden en regelgeving (GDPR) gecontroleerd.
