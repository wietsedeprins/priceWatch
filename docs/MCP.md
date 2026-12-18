# MCP-server (`mcp/pricewatch-mcp`)

> Afgeleid uit spec §5. Aparte service. Claude krijgt **geen** directe databaseverbinding:
> alle bewerkingen verlopen via de beveiligde backend API.

## Tools (16)

| Tool                           | Functie                       |
| ------------------------------ | ----------------------------- |
| `add_product`                  | Product toevoegen             |
| `update_product`               | Product wijzigen              |
| `remove_product`               | Product deactiveren           |
| `list_products`                | Gevolgde producten tonen      |
| `get_product`                  | Productdetails ophalen        |
| `search_product`               | Nieuwe aanbiedingen zoeken    |
| `run_price_check`              | Controle onmiddellijk starten |
| `get_product_prices`           | Actuele prijzen ophalen       |
| `get_price_history`            | Prijshistoriek ophalen        |
| `set_price_threshold`          | Doelprijs instellen           |
| `get_best_offer`               | Goedkoopste aanbieding tonen  |
| `get_active_alerts`            | Actieve meldingen ophalen     |
| `get_savings_report`           | Besparingsrapport             |
| `get_search_status`            | Zoekstatus ophalen            |
| `get_system_status`            | Systeemstatus ophalen         |
| `update_notification_settings` | E-mail en push beheren        |

## Resources en prompts

- Resources: `pricewatch://products`, `pricewatch://alerts`, `pricewatch://settings`, `pricewatch://system`
- Prompts: `daily_price_report`, `find_best_price`, `analyze_price_history`

## Implementatie (Sprint 5)

```
mcp/pricewatch-mcp/src/
├── index.ts                 # STDIO of HTTP volgens MCP_TRANSPORT
├── server.ts                # createMcpServer(api): 16 tools, 4 resources, 3 prompts
├── http.ts                  # Streamable HTTP (stateless) + /health
├── auth/authenticate.ts     # API-sleutel per client, cache, rate limiter
├── tools/{products,discovery,prices,alerts,reports,settings,context}.ts
├── resources/index.ts
├── prompts/index.ts
└── services/api-client.ts   # enige uitgaande verbinding: de backend API
```

- Officiële SDK `@modelcontextprotocol/sdk` (`registerTool`, `registerResource`, `registerPrompt`).
- Elke tool valideert zijn invoer met Zod (uuid's, landen, bedragen met max. 2 decimalen, e-mail)
  vóór er een API-call gebeurt; de API valideert opnieuw. Fouten worden tool-fouten (`isError`),
  met een duidelijke Nederlandse melding (401/403/404/409/422).
- Geen shell-, bestands- of databasetools. `ApiClient` laat alleen `/api/*`-paden toe.
- Mutaties (`add_product`, `update_product`, `remove_product`, `search_product`,
  `run_price_check`, `set_price_threshold`, `update_notification_settings`) worden gelogd (tool,
  doel-id, resultaat; nooit sleutels of payloads). De API schrijft de auditrij met actor
  `api_key:<id>`.

| Tool                           | API                                                                           |
| ------------------------------ | ----------------------------------------------------------------------------- |
| `add_product`                  | `POST /api/products` (limiet 25 → 422)                                        |
| `update_product`               | `PATCH /api/products/:id`                                                     |
| `remove_product`               | `DELETE /api/products/:id` (deactiveren, historiek blijft)                    |
| `list_products`                | `GET /api/products`                                                           |
| `get_product`                  | `GET /api/products/:id`                                                       |
| `search_product`               | `POST /api/products/:id/check` (zoekt nieuwe aanbiedingen in alle landen)     |
| `get_search_status`            | `GET /api/search-status`                                                      |
| `run_price_check`              | `POST /api/products/:id/check` of `POST /api/checks`                          |
| `get_product_prices`           | `GET /api/products/:id/offers`                                                |
| `get_price_history`            | `GET /api/products/:id/price-series` (dag) of `/history` (waarnemingen)       |
| `set_price_threshold`          | `POST /api/products/:id/threshold`                                            |
| `get_best_offer`               | `bestVerifiedOffer` (geverifieerd, gekende verzending) + `cheapestUnverified` |
| `get_active_alerts`            | `GET /api/alerts?active=true`                                                 |
| `get_savings_report`           | `GET /api/reports/savings`                                                    |
| `get_system_status`            | `GET /api/system/status`                                                      |
| `update_notification_settings` | `PATCH /api/settings`, `/api/notifications/channels`, testmelding             |

## Transport en beveiliging

- **STDIO** (lokale Claude Code): gebruikt `PRICEWATCH_API_KEY` van de lokale gebruiker; logs gaan
  naar stderr.
- **Streamable HTTP** (VPS, poort 3005, Caddy-route `/mcp`), stateless (één MCP-server per
  verzoek, JSON-antwoorden). Controles in volgorde:
  1. HTTPS: `X-Forwarded-Proto: https` vereist (standaard in productie, `MCP_REQUIRE_HTTPS`);
     de MCP-container is enkel via Caddy bereikbaar.
  2. Host-header moet in `MCP_ALLOWED_HOSTS` staan (standaard de host van `APP_URL`) en een
     eventuele Origin in `MCP_ALLOWED_ORIGINS` (DNS-rebinding/cross-site) → anders 403.
  3. `Authorization: Bearer pwk_…`: elke client gebruikt zijn **eigen** API-sleutel met scopes
     (`read`, `write`); de server controleert ze via `GET /api/auth/me` (60 s cache, dus een
     ingetrokken sleutel werkt binnen een minuut niet meer). Sessietokens en een server-brede
     sleutel worden geweigerd → 401 met `WWW-Authenticate`.
  4. Rate limit per sleutel (`MCP_RATE_LIMIT_MAX`/min, standaard 60) → 429 met `Retry-After`.
  5. Body max. 1 MB, alleen `POST` (geen sessies of SSE-stream), API-time-out 15 s.
- Gebruikersisolatie: alle data komt uit de API met de sleutel van de aanroeper; een product van
  een andere gebruiker geeft 404. Een `read`-sleutel kan niets wijzigen (403).
- `GET /health` en `/health/live` (zonder authenticatie) voor de Docker-healthcheck.

## Lokale Claude Code-configuratie

Zie `.mcp.json.example` (bouw eerst met `pnpm --filter @pricewatch/mcp build`, of gebruik
`pnpm --filter @pricewatch/mcp dev`). Maak een sleutel aan:

```bash
pnpm --filter @pricewatch/api cli apikey:create --email jij@example.be --name claude --scopes read,write
```

Remote toevoegen (sleutel als header; gebruik een aparte sleutel per client zodat je ze los kunt
intrekken):

```bash
claude mcp add --transport http --scope user pricewatch https://pricewatch.example.be/mcp \
  --header "Authorization: Bearer pwk_..."
```

De HTTP-server moet authenticatie afdwingen. De URL alleen is geen beveiliging.
