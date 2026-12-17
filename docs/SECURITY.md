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
- [ ] Eén consistente, gepinde Prisma-versie.
- [ ] Outbox-events en alertcreatie transactioneel.
- [ ] Notificatieleveringen met unieke idempotentiesleutels.
- [ ] API-sleutels en VAPID private key nooit in Git of frontend.
- [ ] Productlimiet in backend en database-/transactielogica afgedwongen.
- [ ] Tenant-gebonden constraints vóór meerdere klanten worden toegelaten.
- [ ] Webshoptoegang, privacy, gebruiksvoorwaarden en regelgeving (GDPR) gecontroleerd.
