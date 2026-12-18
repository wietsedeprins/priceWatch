import { describe, expect, it } from "vitest";
import { extractProductsFromHtml, parseProductFeed } from "../src/index.js";

const page = (jsonld: unknown, head = "") =>
  `<html><head>${head}<script type="application/ld+json">${JSON.stringify(jsonld)}</script></head><body></body></html>`;

describe("JSON-LD extraction", () => {
  it("reads a Product inside @graph with price, stock, identifiers and BE shipping", () => {
    const html = page(
      {
        "@context": "https://schema.org",
        "@graph": [
          { "@type": "BreadcrumbList" },
          {
            "@type": "Product",
            name: "Sony WH-1000XM5 Zwart",
            brand: { "@type": "Brand", name: "Sony" },
            gtin13: "8712345678906",
            mpn: "WH1000XM5B",
            sku: "SKU-1",
            offers: {
              "@type": "Offer",
              price: "329.00",
              priceCurrency: "EUR",
              availability: "https://schema.org/InStock",
              itemCondition: "https://schema.org/NewCondition",
              seller: { "@type": "Organization", name: "Shop BE" },
              shippingDetails: [
                {
                  "@type": "OfferShippingDetails",
                  shippingDestination: { addressCountry: "NL" },
                  shippingRate: { value: 0, currency: "EUR" },
                },
                {
                  "@type": "OfferShippingDetails",
                  shippingDestination: { addressCountry: "BE" },
                  shippingRate: { value: "4.99", currency: "EUR" },
                },
              ],
            },
          },
        ],
      },
      '<meta property="og:site_name" content="Shop &amp; Co">',
    );
    expect(extractProductsFromHtml(html)).toEqual([
      {
        title: "Sony WH-1000XM5 Zwart",
        brand: "Sony",
        ean: "8712345678906",
        mpn: "WH1000XM5B",
        sku: "SKU-1",
        condition: "NEW",
        productPrice: "329.00",
        currency: "EUR",
        inStock: true,
        retailerName: "Shop BE",
        shippingCost: "4.99",
        deliversToBelgium: true,
      },
    ]);
  });

  it("does not take shipping from other countries and reports doesNotShip to BE", () => {
    const html = page({
      "@type": "Product",
      name: "X",
      offers: {
        "@type": "Offer",
        price: 10,
        priceCurrency: "EUR",
        shippingDetails: {
          shippingDestination: { addressCountry: ["BE", "LU"] },
          doesNotShip: true,
        },
      },
    });
    const [p] = extractProductsFromHtml(html);
    expect(p!.shippingCost).toBeUndefined();
    expect(p!.deliversToBelgium).toBe(false);
  });

  it("skips strikethrough prices, reads VAT flags and out-of-stock", () => {
    const html = page({
      "@type": "Product",
      name: "X",
      offers: {
        "@type": "Offer",
        availability: "OutOfStock",
        priceSpecification: [
          {
            "@type": "UnitPriceSpecification",
            priceType: "https://schema.org/StrikethroughPrice",
            price: 99,
            priceCurrency: "EUR",
          },
          {
            "@type": "UnitPriceSpecification",
            price: "79.95",
            priceCurrency: "EUR",
            valueAddedTaxIncluded: false,
          },
        ],
      },
    });
    expect(extractProductsFromHtml(html)[0]).toMatchObject({
      productPrice: "79.95",
      priceIncludesVat: false,
      inStock: false,
    });
  });

  it("uses an AggregateOffer only when it describes a single price", () => {
    const one = page({
      "@type": "Product",
      name: "X",
      offers: { "@type": "AggregateOffer", lowPrice: 10, highPrice: 10, priceCurrency: "EUR" },
    });
    const range = page({
      "@type": "Product",
      name: "X",
      offers: {
        "@type": "AggregateOffer",
        lowPrice: 10,
        highPrice: 15,
        priceCurrency: "EUR",
        offerCount: 3,
      },
    });
    expect(extractProductsFromHtml(one)[0]!.productPrice).toBe("10.00");
    expect(extractProductsFromHtml(range)[0]!.productPrice).toBeUndefined();
  });

  it("separates new and refurbished offers on one page", () => {
    const html = page({
      "@type": "Product",
      name: "X",
      offers: [
        { "@type": "Offer", price: 100, priceCurrency: "EUR", itemCondition: "NewCondition" },
        {
          "@type": "Offer",
          price: 70,
          priceCurrency: "EUR",
          itemCondition: "RefurbishedCondition",
        },
      ],
    });
    expect(extractProductsFromHtml(html).map((p) => [p.condition, p.productPrice])).toEqual([
      ["NEW", "100.00"],
      ["REFURBISHED", "70.00"],
    ]);
  });

  it("falls back to Open Graph product tags and ignores broken JSON", () => {
    const html = `<script type="application/ld+json">{broken</script>
      <meta property="og:title" content="Kaffeemaschine">
      <meta property="product:price:amount" content="89,99">
      <meta property="product:price:currency" content="EUR">
      <meta property="product:availability" content="in stock">`;
    expect(extractProductsFromHtml(html)).toEqual([
      { title: "Kaffeemaschine", productPrice: "89.99", currency: "EUR", inStock: true },
    ]);
  });

  it("returns nothing for pages without product data (never guesses)", () => {
    expect(extractProductsFromHtml("<html><body>Prijs: €199</body></html>")).toEqual([]);
  });
});

describe("product feeds", () => {
  it("parses a Google Merchant RSS feed with BE shipping and active sale price", () => {
    const xml = `<?xml version="1.0"?>
<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0"><channel>
  <item>
    <g:id>A1</g:id><title>Sony WH-1000XM5 &amp; case</title><link>https://www.shop.nl/p/a1</link>
    <g:price>349.00 EUR</g:price><g:sale_price>299.00 EUR</g:sale_price>
    <g:sale_price_effective_date>2026-12-01T00:00:00Z/2026-12-31T23:59:59Z</g:sale_price_effective_date>
    <g:availability>in_stock</g:availability><g:condition>new</g:condition>
    <g:gtin>8712345678906</g:gtin><g:brand>Sony</g:brand><g:mpn>WH1000XM5</g:mpn>
    <g:shipping><g:country>NL</g:country><g:price>0.00 EUR</g:price></g:shipping>
    <g:shipping><g:country>BE</g:country><g:price>6.95 EUR</g:price></g:shipping>
  </item>
  <item><g:id>A2</g:id><title>No link</title><g:price>1 EUR</g:price></item>
</channel></rss>`;
    expect(parseProductFeed(xml, new Date("2026-12-18T07:00:00Z"))).toEqual([
      {
        title: "Sony WH-1000XM5 & case",
        url: "https://www.shop.nl/p/a1",
        productPrice: "299.00",
        currency: "EUR",
        inStock: true,
        condition: "NEW",
        ean: "8712345678906",
        mpn: "WH1000XM5",
        brand: "Sony",
        sku: "A1",
        shippingCost: "6.95",
        deliversToBelgium: true,
      },
    ]);
    // After the sale period the regular price applies.
    expect(parseProductFeed(xml, new Date("2027-01-02T00:00:00Z"))[0]!.productPrice).toBe("349.00");
  });

  it("parses a tab-separated feed without BE shipping as UNKNOWN shipping", () => {
    const tsv =
      "id\ttitle\tlink\tprice\tavailability\tgtin\tshipping\nB1\tMixer\thttps://www.shop.de/b1\t49,99 EUR\tout of stock\t8712345678906\tDE:::0 EUR";
    const [p] = parseProductFeed(tsv);
    expect(p).toMatchObject({ productPrice: "49.99", inStock: false, ean: "8712345678906" });
    expect(p!.shippingCost).toBeUndefined();
  });
});
