/** Base class for expected, client-facing errors. */
export class AppError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number = 500,
    public readonly code: string = "INTERNAL_ERROR",
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = new.target.name;
  }
}

export class ValidationError extends AppError {
  constructor(message = "Ongeldige invoer", details?: unknown) {
    super(message, 400, "VALIDATION_ERROR", details);
  }
}

export class UnauthorizedError extends AppError {
  constructor(message = "Niet geauthenticeerd") {
    super(message, 401, "UNAUTHORIZED");
  }
}

export class ForbiddenError extends AppError {
  constructor(message = "Geen toegang") {
    super(message, 403, "FORBIDDEN");
  }
}

export class NotFoundError extends AppError {
  constructor(message = "Niet gevonden") {
    super(message, 404, "NOT_FOUND");
  }
}

export class ConflictError extends AppError {
  constructor(message = "Conflict", details?: unknown) {
    super(message, 409, "CONFLICT", details);
  }
}

export class LimitExceededError extends AppError {
  constructor(message = "Limiet bereikt", details?: unknown) {
    super(message, 422, "LIMIT_EXCEEDED", details);
  }
}

export function isAppError(err: unknown): err is AppError {
  return err instanceof AppError;
}

export class ServiceUnavailableError extends AppError {
  constructor(message = "Dienst tijdelijk niet beschikbaar") {
    super(message, 503, "SERVICE_UNAVAILABLE");
  }
}
