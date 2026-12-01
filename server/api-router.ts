import type { CookieSerializeOptions } from "@fastify/cookie";

export interface ApiRequest {
  method: string;
  url: string;
  headers: Record<string, string | undefined>;
  cookies: Record<string, string | undefined>;
  params: Record<string, string>;
  query: unknown;
  body: unknown;
}

export interface ApiReply {
  header(name: string, value: string): ApiReply;
  code(status: number): ApiReply;
  send(body: unknown): ApiReply;
  setCookie(
    name: string,
    value: string,
    options: CookieSerializeOptions,
  ): ApiReply;
  clearCookie(name: string, options: CookieSerializeOptions): ApiReply;
}

export type ApiHandler = (request: ApiRequest, reply: ApiReply) => unknown;
export interface ApiRouteOptions {
  bodyLimit?: number;
  config?: { rateLimit?: false | { max: number; timeWindow: "1 minute" } };
}

type RegisterRoute = {
  (path: string, handler: ApiHandler): void;
  (path: string, options: ApiRouteOptions, handler: ApiHandler): void;
};

export interface ApiRouter {
  get: RegisterRoute;
  post: RegisterRoute;
  put: RegisterRoute;
  addHook(name: "preHandler" | "onSend", handler: ApiHandler): void;
  setErrorHandler(
    handler: (error: unknown, request: ApiRequest, reply: ApiReply) => unknown,
  ): void;
}
