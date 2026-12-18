# Security

> Afgeleid uit spec §5, §6, §7 en §11. De audit van Sprint 6 met bevindingen en resterende
> risico's: [SECURITY_AUDIT.md](SECURITY_AUDIT.md); de controle vóór productie:
> [PRODUCTION_CHECKLIST.md](PRODUCTION_CHECKLIST.md).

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
  Het IP is dat van de bezoeker: Caddy zet `X-Real-IP`, de web-app geeft het door als
  `X-Forwarded-For`, en de API vertrouwt die header alleen van private netwerken (`API_TRUST_PROXY`).
- Auditlog in dezelfde transactie als elke mutatie (inclusief login, mislukte login, sleutelbeheer).
- Logs bevatten geen tokens of wachtwoorden (pino-redactie; request-headers worden niet gelogd).

## Discovery (Sprint 2)

- Alle externe pagina's lopen via `PoliteFetcher`: per verzoek én per redirect domeinbeleid,
  DNS-controle tegen private/loopback/link-local adressen (SSRF), `robots.txt` (RFC 9309;
  onbereikbaar = alles verboden, 404 = toegestaan, `Crawl-delay` gerespecteerd) en een
  rate limit per domein (standaard 1 verzoek / 5 s, gedeeld via Redis over alle workers).
- Geen IP-hosts, interne hostnamen, credentials in URL's of niet-standaardpoorten.
- CAPTCHA-, bot-challenge- en loginpagina's en HTTP 401/403 stoppen het verzoek; er wordt nooit
  geprobeerd ze te omzeilen. Geen cookies, geen logins.
- Responses zijn begrensd in tijd en grootte; JSON-LD/feeds worden enkel geparsed, nooit uitgevoerd.
- Playwright (optioneel) laadt alleen documenten/scripts/XHR van dezelfde site; afbeeldingen,
  fonts, media en third-party requests worden geblokkeerd; redirects naar een andere site worden geweigerd.
- Identificeerbare User-Agent (`DISCOVERY_USER_AGENT`) met contact-URL; `DISCOVERY_BLOCKED_DOMAINS`
  om een site onmiddellijk uit te sluiten.
- `SEARCH_API_KEY` komt uit de omgeving, wordt enkel naar de zoek-API gestuurd en nooit gelogd.
  De mockprovider wordt in productie geweigerd.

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

## Meldingen en Web Push (Sprint 4)

- **VAPID:** de private key staat enkel in `.env` van de notification-worker; de API kent alleen
  de publieke sleutel en de frontend haalt die op via de BFF. Nooit committen.
- **CSRF:** sessiecookie `pw_session` is httpOnly + SameSite=Strict (+ Secure bij HTTPS);
  BFF-mutaties vereisen `Origin` = app en `Content-Type: application/json`. De API weigert
  mutaties met een vreemde `Origin` of `Sec-Fetch-Site: cross-site`.
- **Eigenaarschap:** kanalen, toestellen en logboeken worden altijd op `userId` gefilterd;
  andermans resources geven 404.
- **SSRF:** push-endpoints enkel via HTTPS naar gekende pushdiensten (allowlist, uitbreidbaar met
  `PUSH_ENDPOINT_HOSTS`); gecontroleerd bij registratie én opnieuw vóór verzending.
- **Opruimen:** 404/410 van de pushdienst verwijdert het toestel; na 5 opeenvolgende fouten (of
  een permanente fout zoals 401/403/413) wordt het toestel gedeactiveerd.
- **Minimale payloads:** titel, korte tekst, app-relatieve URL, tag en alert-id (max 3000 bytes);
  geen e-mailadressen, tokens of retailer-URL's. De service worker opent enkel app-relatieve paden.
- **SMTP:** STARTTLS verplicht (of implicit TLS); onversleuteld enkel voor lokale tests en
  geweigerd in productie. HTML-sjablonen escapen alle gegevens; links enkel `http(s)`.
- **Systeemfouten** in meldingen bevatten een generieke tekst, nooit stacktraces of secrets.

## Dashboard en MCP (Sprint 5)

- **MCP HTTP**: alleen via Caddy (HTTPS, `X-Forwarded-Proto`), Host/Origin-validatie,
  API-sleutel per client (geverifieerd door de API, nooit een gedeelde server-sleutel),
  rate limit per sleutel, max. 1 MB body, geen sessies. Geen shell-, bestands- of databasetools;
  de MCP-server spreekt alleen `/api/*` aan.
- **BFF-proxy**: `/api/pw/*` laat enkel een vaste lijst van dashboard-calls door (geen API-sleutels,
  geen login, geen open relay) en past dezelfde CSRF-controle toe (Origin + JSON).
- **Gedeelde zoekbronnen**: aan/uit zetten vereist scope `admin` én rol `ADMIN` (sessies hebben
  alle scopes, maar een gewone gebruiker mag geen gedeelde configuratie wijzigen). De `config`
  van een bron (mogelijk met sleutels) wordt nooit teruggegeven.
- **Links**: winkel-URL's worden alleen als link getoond bij `http(s)` (`rel="noopener noreferrer nofollow"`).

## Productie (Sprint 6)

- **Netwerk:** `backend` intern (geen internet voor PostgreSQL, Redis, API, web, MCP); alleen de
  workers en Caddy op `egress`; alleen Caddy publiceert 80/443.
- **Containers:** `cap_drop: ALL`, `no-new-privileges`, read-only root-FS, pids- en
  resource-limits, non-root, gepinde images.
- **Redis:** wachtwoord (`REDIS_PASSWORD`), AOF + RDB, `noeviction`.
- **Caddy:** HSTS, CSP `frame-ancestors 'none'`, `X-Frame-Options`, `Permissions-Policy`,
  COOP, admin-API uit, body-limiet 1 MB, JSON-toegangslog (zonder `Authorization`/`Cookie`).
- **Configuratie:** `preflight.sh` weigert zwakke of voorbeeldwachtwoorden, `http://`-APP_URL,
  `mock`-provider, onveilige SMTP en `MCP_REQUIRE_HTTPS=false`; de API start niet in productie
  zonder `https://`-APP_URL.
- **Database-uitval:** `503 SERVICE_UNAVAILABLE` zonder verbindingsgegevens.
- **Retentie:** nachtelijke verwijdering van oude sessies, sleutels, auditlog, leveringslogs,
  zoekruns, controles en outbox-events (instelbaar, zie OPERATIONS_MANUAL).
- **Back-ups:** AES-256 (PBKDF2), passphrase alleen uit een bestand, checksum, maandelijkse
  hersteltest.
- **Afhankelijkheden:** `pnpm audit` zonder bevindingen (override voor `effect`).

## Checklist vóór productie

De volledige checklist staat in [PRODUCTION_CHECKLIST.md](PRODUCTION_CHECKLIST.md).

- [x] Zoekprovider configureerbaar (zonder API-toegang enkel mockdata lokaal).
- [x] Eén consistente, gepinde Prisma-versie.
- [x] Outbox-events en alertcreatie transactioneel.
- [x] Notificatieleveringen met unieke idempotentiesleutels.
- [x] API-sleutels en VAPID private key nooit in Git of frontend (`.gitignore`, `.dockerignore`,
      alleen server-side; preflight controleert `.env`).
- [x] Productlimiet in backend en database-/transactielogica afgedwongen.
- [x] Back-ups versleuteld, gecontroleerd en hersteltest geautomatiseerd.
- [ ] Tenant-gebonden constraints vóór meerdere klanten worden toegelaten.
- [ ] Webshoptoegang, privacy, gebruiksvoorwaarden en regelgeving (GDPR) gecontroleerd.
