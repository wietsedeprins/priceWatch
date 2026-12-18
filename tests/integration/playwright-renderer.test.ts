import { createServer, type Server } from "node:http";
import { createRequire } from "node:module";
import {
  InMemoryDomainRateLimiter,
  PlaywrightRenderer,
  extractProductsFromHtml,
} from "@pricewatch/discovery";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

function playwrightAvailable(): boolean {
  try {
    createRequire(import.meta.url)("playwright");
    return true;
  } catch {
    return false;
  }
}

/**
 * Real headless Chromium against a local page whose product data only exists after
 * JavaScript runs. Skipped where Playwright is not installed (it is optional).
 */
describe.skipIf(!playwrightAvailable())("Playwright renderer with real Chromium", () => {
  let server: Server;
  let base: string;
  const renderer = new PlaywrightRenderer({
    userAgent: "PriceWatchBot/test",
    timeoutMs: 15_000,
    rateLimiter: new InMemoryDomainRateLimiter({ defaultIntervalMs: 0 }),
    settleMs: 300,
  });

  beforeAll(async () => {
    server = createServer((req, res) => {
      if (req.url === "/p/1") {
        res.setHeader("content-type", "text/html");
        res.end(`<html><body><script>
          const s = document.createElement("script");
          s.type = "application/ld+json";
          s.textContent = JSON.stringify({"@type":"Product","name":"JS Product","offers":{"@type":"Offer","price":"42.50","priceCurrency":"EUR"}});
          document.head.appendChild(s);
        </script></body></html>`);
      } else {
        res.statusCode = 404;
        res.end();
      }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    base = `http://localhost:${typeof address === "object" && address ? address.port : 0}`;
  });

  afterAll(async () => {
    await renderer.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("extracts JSON-LD that is created by client-side JavaScript", async () => {
    const page = await renderer.render(`${base}/p/1`);
    expect(extractProductsFromHtml(page.html)).toEqual([
      { title: "JS Product", productPrice: "42.50", currency: "EUR" },
    ]);
  }, 30_000);
});
