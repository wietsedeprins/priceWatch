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

## Projectstructuur

```
mcp/pricewatch-mcp/
├── src/
│   ├── index.ts
│   ├── server.ts
│   ├── auth/authenticate.ts
│   ├── tools/{products,discovery,prices,alerts,reports,settings}.ts
│   ├── resources/{products,alerts,system}.ts
│   └── services/api-client.ts
├── tests/
├── package.json
└── tsconfig.json
```

## Registratiepatroon (voorbeeld, geen productiecode)

```ts
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

const API_URL = process.env.PRICEWATCH_API_URL!;
const API_KEY = process.env.PRICEWATCH_API_KEY!;

export const server = new McpServer({ name: "pricewatch-mcp", version: "1.0.0" });

async function apiRequest(path: string, method = "GET", body?: unknown) {
  const response = await fetch(`${API_URL}${path}`, {
    method,
    headers: { Authorization: `Bearer ${API_KEY}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error(`PriceWatch API error: ${response.status}`);
  return response.json();
}

server.tool(
  "list_products",
  "List all monitored products.",
  { activeOnly: z.boolean().default(true) },
  async ({ activeOnly }) => {
    const data = await apiRequest(`/api/products?active=${activeOnly}`);
    return { content: [{ type: "text", text: JSON.stringify(data) }] };
  },
);
```

Controleer bij implementatie de actuele SDK-API (bv. `registerTool` vs. `tool`) in de
officiële documentatie: https://github.com/modelcontextprotocol/typescript-sdk

## Transport en beveiliging

- STDIO voor lokale Claude Code-ontwikkeling.
- Streamable HTTP voor VPS en externe MCP-clients (poort 3005, Caddy-route `/mcp`).
- Remote transport uitsluitend via HTTPS; valideer Origin- en Host-headers.
- OAuth of afzonderlijke, roteerbare API-sleutels met scopes.
- Rate limiting, input/output-validatie, time-outs en gebruikersisolatie.
- Geen willekeurige shell-uitvoering en geen directe database-toegang.
- Belangrijke mutaties loggen (auditlog via de API).

## Lokale Claude Code-configuratie

Zie `.mcp.json.example`. Remote toevoegen:

```bash
claude mcp add --transport http --scope user pricewatch https://pricewatch.example.be/mcp
```

De HTTP-server moet authenticatie afdwingen. De URL alleen is geen beveiliging.
