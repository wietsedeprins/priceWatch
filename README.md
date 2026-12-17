# PriceWatch OS

Zelfstandig prijsmonitoringsplatform dat dagelijks producten en aanbiedingen ontdekt in
**België, Nederland, Duitsland en Frankrijk**, totale aankoopprijzen (levering in België)
vergelijkt en waarschuwt via **e-mail en Web Push** zodra een ingestelde drempel bereikt wordt.
Beheer kan ook via Claude (eigen MCP-server).

> **Status:** voorbereiding — specificatie en projectdocumentatie staan klaar.
> De applicatie is nog niet gegenereerd (volgende stap: Sprint 0, zie `docs/SPRINTS.md`).

## Configuratie

| Onderdeel | Keuze |
|---|---|
| Landen | BE / NL / DE / FR |
| Zoekmethode | Automatische discovery via configureerbare providers |
| Frequentie | Dagelijks om 07:00 (Europe/Brussels) + "Controleer nu" |
| Notificaties | E-mail en Web Push |
| Productlimiet | 25 actieve producten |
| Ambitie | Personal-commercial, multi-user voorbereid |
| Valuta / taal | EUR, Nederlands dashboard |
| Hosting | Europese VPS, Docker Compose |
| Claude | Eigen MCP-server (Claude Code en Claude Desktop) |

## Stack
TypeScript monorepo (pnpm) · Next.js PWA · Fastify · PostgreSQL 17 + Prisma · Redis + BullMQ ·
Playwright · Zod · MCP TypeScript SDK · Caddy · Docker Compose

## Documentatie
- [Specificatie (PDF)](docs/spec/PriceWatch_OS_Technisch_Ontwikkelpakket_v1.0.pdf)
- [Architectuur](docs/ARCHITECTURE.md)
- [Database](docs/DATABASE.md)
- [API](docs/API.md)
- [MCP](docs/MCP.md)
- [Security](docs/SECURITY.md)
- [Deployment](docs/DEPLOYMENT.md)
- [Testing](docs/TESTING.md)
- [Sprints](docs/SPRINTS.md)
- [Claude Code-instructies](CLAUDE.md)
