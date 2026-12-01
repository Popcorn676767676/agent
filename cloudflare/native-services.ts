import { D1_ORIGIN } from "../shared/d1-protocol";
import { openD1, remoteD1Transport } from "../server/d1-db";

export function serviceFetch(service: Fetcher): typeof fetch {
  return (input, init) => service.fetch(input, { ...init, redirect: "manual" });
}

export function executionDatabase(service: Fetcher, token: string | undefined) {
  return openD1(
    remoteD1Transport(
      {
        DB_BACKEND: "d1",
        D1_URL: D1_ORIGIN,
        D1_AUTH_TOKEN: token,
      },
      serviceFetch(service),
    ),
  );
}
