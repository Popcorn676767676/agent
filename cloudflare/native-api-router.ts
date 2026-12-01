import { parseCookie, stringifySetCookie } from "cookie";
import type {
  ApiHandler,
  ApiReply,
  ApiRequest,
  ApiRouteOptions,
  ApiRouter,
} from "../server/api-router";
import type { StudioDatabase } from "./studio-api";
import { hash } from "../server/auth";
import { BaseError } from "viem";

class RequestError extends Error {
  constructor(
    public statusCode: number,
    message: string,
  ) {
    super(message);
  }
}

async function jsonBody(request: Request, limit: number) {
  if (request.body === null) return undefined;
  const contentType = request.headers
    .get("content-type")
    ?.split(";")[0]
    .trim()
    .toLowerCase();
  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });
  let bytes = 0;
  let text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.byteLength && contentType !== "application/json")
        throw new RequestError(415, "Use application/json");
      bytes += value.byteLength;
      if (bytes > limit) throw new RequestError(413, "Request is too large");
      text += decoder.decode(value, { stream: true });
    }
    return bytes === 0 ? undefined : JSON.parse(text + decoder.decode());
  } catch (error) {
    await reader.cancel().catch(() => {});
    if (error instanceof RequestError) throw error;
    throw new RequestError(400, "Invalid JSON");
  } finally {
    reader.releaseLock();
  }
}

type Route = {
  method: string;
  path: string;
  segments: string[];
  handler: ApiHandler;
  options: ApiRouteOptions;
};

export function nativeApiRouter(rateDatabase: StudioDatabase) {
  const routes: Route[] = [];
  const preHandlers: ApiHandler[] = [];
  const onSend: ApiHandler[] = [];
  let errorHandler: Parameters<ApiRouter["setErrorHandler"]>[0];
  const register =
    (method: string) =>
    (
      path: string,
      options: ApiRouteOptions | ApiHandler,
      handler?: ApiHandler,
    ) => {
      routes.push({
        method,
        path,
        segments: path.split("/"),
        handler: typeof options === "function" ? options : handler!,
        options: typeof options === "function" ? {} : options,
      });
    };
  const router: ApiRouter = {
    get: register("GET"),
    post: register("POST"),
    put: register("PUT"),
    addHook(name, handler) {
      (name === "preHandler" ? preHandlers : onSend).push(handler);
    },
    setErrorHandler(handler) {
      errorHandler = handler;
    },
  };

  async function handle(request: Request) {
    const { pathname, search, searchParams } = new URL(request.url);
    const head = request.method === "HEAD";
    const method = head ? "GET" : request.method;
    const segments = pathname.split("/");
    const route = routes.find(
      (r) =>
        r.method === method &&
        r.segments.length === segments.length &&
        r.segments.every(
          (segment, i) =>
            segment === segments[i] || (segment.startsWith(":") && segments[i]),
        ),
    );
    const headers = new Headers({
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Type": "application/json; charset=utf-8",
    });
    if (!route)
      return new Response(
        head ? null : JSON.stringify({ error: "Endpoint not found" }),
        { status: 404, headers },
      );

    let status = 200;
    let body: unknown;
    let sent = false;
    const reply: ApiReply = {
      code(value) {
        status = value;
        return this;
      },
      header(name, value) {
        headers.set(name, value);
        return this;
      },
      send(value) {
        body = value;
        sent = true;
        return this;
      },
      setCookie(name, value, { secure, ...options }) {
        headers.append(
          "Set-Cookie",
          stringifySetCookie({ name, value, ...options, secure: !!secure }),
        );
        return this;
      },
      clearCookie(name, options) {
        return this.setCookie(name, "", {
          ...options,
          maxAge: 0,
          expires: new Date(0),
        });
      },
    };
    const input: ApiRequest = {
      method,
      url: pathname + search,
      headers: Object.fromEntries(request.headers),
      cookies: parseCookie(request.headers.get("cookie") || ""),
      params: Object.create(null),
      query: Object.fromEntries(searchParams),
      body: undefined,
    };
    try {
      for (const [i, segment] of route.segments.entries()) {
        if (segment.startsWith(":"))
          input.params[segment.slice(1)] = decodeURIComponent(segments[i]);
      }
      const limit = route.options.config?.rateLimit;
      if (limit !== false) {
        const bucket = Math.floor(Date.now() / 60000);
        const ip = request.headers.get("cf-connecting-ip") || "local";
        const key = hash(
          `api:${ip}:${limit ? route.path : "global"}:${bucket}`,
        );
        const hit = await rateDatabase
          .prepare(
            "INSERT INTO rate_limits(key,count,expires_at) VALUES(?,1,?) ON CONFLICT(key) DO UPDATE SET count=count+1 RETURNING count",
          )
          .bind(key, (bucket + 2) * 60000)
          .first<{ count: number }>();
        if (!hit)
          throw new RequestError(503, "Rate limit storage is unavailable");
        if (hit.count > (limit?.max ?? 120)) {
          reply.header(
            "Retry-After",
            String(60 - (Math.floor(Date.now() / 1000) % 60)),
          );
          throw new RequestError(429, "Too many requests. Try again shortly.");
        }
      }
      if (method !== "GET")
        input.body = await jsonBody(request, route.options.bodyLimit ?? 262144);
      for (const hook of preHandlers) {
        await hook(input, reply);
        if (sent) break;
      }
      if (!sent) {
        const value = await route.handler(input, reply);
        if (!sent) body = value;
      }
    } catch (error) {
      await errorHandler(
        error instanceof BaseError
          ? new RequestError(
              503,
              "Network verification is unavailable. Try again shortly.",
            )
          : error,
        input,
        reply,
      );
    }
    for (const hook of onSend) await hook(input, reply);
    return new Response(head || status === 204 ? null : JSON.stringify(body), {
      status,
      headers,
    });
  }
  return { router, handle };
}
