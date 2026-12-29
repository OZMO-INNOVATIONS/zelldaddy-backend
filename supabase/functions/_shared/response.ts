import { getCorsHeaders } from "./cors.ts";

export interface ErrorPayload {
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

export function okResponse<T>(
  req: Request,
  data: T,
  meta: Record<string, unknown> = {},
  status = 200,
): Response {
  return new Response(
    JSON.stringify({ success: true, data, meta }),
    {
      status,
      headers: {
        ...getCorsHeaders(req),
        "Content-Type": "application/json",
      },
    },
  );
}

export function errorResponse(
  req: Request,
  status: number,
  error: ErrorPayload,
): Response {
  return new Response(
    JSON.stringify({
      success: false,
      error: {
        code: error.code,
        message: error.message,
        details: error.details ?? {},
      },
    }),
    {
      status,
      headers: {
        ...getCorsHeaders(req),
        "Content-Type": "application/json",
      },
    },
  );
}

export function logStructured(
  level: "info" | "warn" | "error",
  event: string,
  fields: Record<string, unknown> = {},
): void {
  const line = JSON.stringify({
    timestamp: new Date().toISOString(),
    level,
    event,
    ...fields,
  });
  if (level === "error") {
    console.error(line);
  } else if (level === "warn") {
    console.warn(line);
  } else {
    console.log(line);
  }
}
