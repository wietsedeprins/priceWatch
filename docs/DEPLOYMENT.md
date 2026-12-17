# Deployment

> Afgeleid uit spec §6, §9 en §10. Docker-bestanden en Caddyfile worden in Sprint 0 / 6
> effectief aangemaakt en getest; onderstaande is de referentieconfiguratie.

## Lokaal (Mac, Apple Silicon)

Vereist: Docker Desktop, Git, Node.js LTS, pnpm, Claude Code.

```bash
node --version && pnpm --version && docker compose version && claude --version
```

```bash
pnpm install
cp .env.example .env
docker compose -f docker-compose.dev.yml up -d --build
pnpm --filter database exec prisma generate
pnpm --filter database exec prisma migrate dev
pnpm dev
```

| Onderdeel | Lokale URL |
|---|---|
| Dashboard | http://localhost:3000 |
| API | http://localhost:3001 |
| API Health | http://localhost:3001/api/health |
| MCP | http://localhost:3005/mcp |
| PostgreSQL / Redis | Intern Docker-netwerk |

MCP controleren: `claude mcp list`, dan in Claude Code `/mcp` en bv.
"Toon mijn PriceWatch systeemstatus." / "Voeg een testproduct toe met doelprijs 100 euro."

Push activeren: dashboard via HTTPS (localhost is uitzondering) → Instellingen → Notificaties
→ Push activeren → testmelding. Op iPhone/iPad moet de PWA op het beginscherm staan.

## Productie (Europese VPS)

| Onderdeel | Specificatie |
|---|---|
| CPU / RAM / opslag | 4 vCPU / 8 GB / 160 GB NVMe |
| OS | Ubuntu Server 24.04 LTS |
| Containers | Docker Engine + Compose-plugin |
| SSL | Caddy |
| Back-up | Versleutelde externe opslag |

```bash
sudo apt update && sudo apt upgrade -y
sudo apt install -y ca-certificates curl git ufw fail2ban
sudo ufw allow OpenSSH && sudo ufw allow 80/tcp && sudo ufw allow 443/tcp && sudo ufw enable
```

Docker Engine installeren volgens https://docs.docker.com/engine/install/ubuntu/

```bash
git clone YOUR_PRIVATE_REPOSITORY_URL pricewatch-os && cd pricewatch-os
cp .env.example .env && nano .env
docker compose up -d --build
docker compose ps
docker compose logs -f api
```

Database-migraties als **afzonderlijke deploystap**; API-containers voeren niet automatisch
migraties uit bij het opstarten.

## Docker Compose (referentie, productie)

```yaml
name: pricewatch

services:
  postgres:
    image: postgres:17-alpine
    restart: unless-stopped
    environment:
      POSTGRES_DB: pricewatch
      POSTGRES_USER: pricewatch
      POSTGRES_PASSWORD: ${DB_PASSWORD}
    volumes: [postgres_data:/var/lib/postgresql/data]
    networks: [backend]
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U pricewatch -d pricewatch"]
      interval: 10s
      timeout: 5s
      retries: 5

  redis:
    image: redis:7-alpine
    restart: unless-stopped
    command: redis-server --appendonly yes
    volumes: [redis_data:/data]
    networks: [backend]
    healthcheck:
      test: ["CMD", "redis-cli", "ping"]
      interval: 10s
      timeout: 5s
      retries: 5

  api:
    build: { context: ., dockerfile: apps/api/Dockerfile }
    restart: unless-stopped
    env_file: .env
    depends_on:
      postgres: { condition: service_healthy }
      redis: { condition: service_healthy }
    networks: [backend]

  web:
    build: { context: ., dockerfile: apps/web/Dockerfile }
    restart: unless-stopped
    env_file: .env
    depends_on: [api]
    networks: [backend]

  worker:
    build: { context: ., dockerfile: apps/worker/Dockerfile }
    restart: unless-stopped
    env_file: .env
    depends_on:
      postgres: { condition: service_healthy }
      redis: { condition: service_healthy }
    networks: [backend]

  notification-worker:
    build: { context: ., dockerfile: apps/notification-worker/Dockerfile }
    restart: unless-stopped
    env_file: .env
    depends_on:
      postgres: { condition: service_healthy }
      redis: { condition: service_healthy }
    networks: [backend]

  mcp:
    build: { context: ., dockerfile: mcp/pricewatch-mcp/Dockerfile }
    restart: unless-stopped
    env_file: .env
    depends_on: [api]
    networks: [backend]

  caddy:
    image: caddy:2-alpine
    restart: unless-stopped
    ports: ["80:80", "443:443"]
    volumes:
      - ./infrastructure/caddy/Caddyfile:/etc/caddy/Caddyfile:ro
      - caddy_data:/data
      - caddy_config:/config
    depends_on: [web, mcp]
    networks: [backend]

volumes:
  postgres_data:
  redis_data:
  caddy_data:
  caddy_config:

networks:
  backend:
    driver: bridge
```

Nog te bouwen in de sprints: applicatie-Dockerfiles, interne health endpoints, resource
limits, non-root gebruikers, migratiejob en back-upjobs.

## Caddyfile (referentie)

```
pricewatch.example.be {
    encode zstd gzip

    @mcp path /mcp /mcp/*
    handle @mcp {
        reverse_proxy mcp:3005
    }

    handle {
        reverse_proxy web:3000
    }

    header {
        X-Content-Type-Options nosniff
        Referrer-Policy strict-origin-when-cross-origin
        -Server
    }
}
```

## Back-upstrategie
- Dagelijkse PostgreSQL-back-up; 14 dagelijkse en 8 wekelijkse bewaren.
- Versleutelde externe opslag.
- Maandelijks herstel testen.
- Redis AOF-persistentie; PostgreSQL blijft de bron van waarheid.

## Budget (indicatief per maand)

| Kost | Indicatie |
|---|---|
| Europese VPS | €20–35 |
| Externe back-ups | €3–5 |
| Zoek-API | €5–30 |
| E-mail | €0–5 |
| Web Push | Gratis |
| Domein | €1–2 |
| Claude API | Optioneel |
| **Totaal** | **circa €29–77** |
