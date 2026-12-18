import { describe, expect, it } from "vitest";
import { clientIpFrom } from "./client-ip";

describe("clientIpFrom", () => {
  it("accepts a single IPv4 or IPv6 address", () => {
    expect(clientIpFrom("203.0.113.7")).toBe("203.0.113.7");
    expect(clientIpFrom(" 2001:db8::1 ")).toBe("2001:db8::1");
  });

  it("ignores missing, malformed or list values", () => {
    expect(clientIpFrom(null)).toBeNull();
    expect(clientIpFrom("")).toBeNull();
    expect(clientIpFrom("203.0.113.7, 10.0.0.1")).toBeNull();
    expect(clientIpFrom("evil\r\nx-injected: 1")).toBeNull();
    expect(clientIpFrom("localhost")).toBeNull();
  });
});
