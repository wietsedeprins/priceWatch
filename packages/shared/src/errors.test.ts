import { describe, expect, it } from "vitest";
import {
  AppError,
  isAppError,
  LimitExceededError,
  NotFoundError,
  ValidationError,
} from "./errors.js";

describe("errors", () => {
  it("carries status codes and codes", () => {
    expect(new NotFoundError().statusCode).toBe(404);
    expect(new ValidationError("x", { a: 1 }).details).toEqual({ a: 1 });
    expect(new LimitExceededError().code).toBe("LIMIT_EXCEEDED");
  });

  it("identifies app errors", () => {
    expect(isAppError(new NotFoundError())).toBe(true);
    expect(isAppError(new Error("x"))).toBe(false);
    expect(new NotFoundError()).toBeInstanceOf(AppError);
    expect(new NotFoundError().name).toBe("NotFoundError");
  });
});
