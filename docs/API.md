# Backend API

> Afgeleid uit spec §8 (Sprint 1-prompt). Fastify + TypeScript, intern bereikbaar op poort 3001.
> Wordt in Sprint 1 aangevuld met request/response-schema's (Zod) en foutcodes.

## Endpoints (Sprint 1)

| Methode              | Pad                           | Doel                                                          |
| -------------------- | ----------------------------- | ------------------------------------------------------------- |
| POST / GET           | `/api/products`               | Product toevoegen / gevolgde producten oplijsten (`?active=`) |
| GET / PATCH / DELETE | `/api/products/:id`           | Product ophalen / wijzigen / deactiveren                      |
| POST                 | `/api/products/:id/threshold` | Doelprijs (price rule) instellen                              |
| GET                  | `/api/products/:id/history`   | Prijshistoriek                                                |
| GET                  | `/api/products/:id/offers`    | Aanbiedingen per retailer/land                                |
| GET                  | `/api/alerts`                 | Alerts                                                        |
| GET / PATCH          | `/api/settings`               | Gebruikersinstellingen                                        |
| GET                  | `/api/health`                 | Health check                                                  |

Bijkomende endpoints volgen in latere sprints (o.a. "Controleer nu", push-subscriptions,
notificatie-instellingen, besparingsrapport, zoek- en systeemstatus) — nodig voor de MCP-tools.

## Vereisten

- Authenticatie en autorisatie; strikte gebruikersisolatie (alles gefilterd op `userId`).
- Zod-validatie op alle invoer.
- Paginering en filtering.
- Auditlogs voor belangrijke mutaties.
- Rate limiting.
- Limiet van 25 actieve producten server-side (in een transactie).
- Geldbedragen als Decimal; in JSON als string serialiseren om precisieverlies te vermijden.
- Tests: CRUD, permissies, integriteit en productlimiet.
