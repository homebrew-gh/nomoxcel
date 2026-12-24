/** The one way the app talks to NoMoXcel's own server (`/api/v1`, docs/openapi.json). */
import { ApiError } from "../apiError";

let onSignedOut: (() => void) | null = null;
export function setSignedOutHandler(handler: (() => void) | null) {
  onSignedOut = handler;
}

const CONFLICT = "This was changed somewhere else since you opened it. Reload the page, then make your change again.";

export type Send = { method?: string; json?: unknown; raw?: Blob };

async function call(path: string, { method, json, raw }: Send): Promise<Response> {
  const headers: Record<string, string> = { Accept: "application/json" };
  let body: BodyInit | undefined;
  if (raw) {
    body = raw;
    headers["Content-Type"] = raw.type || "application/octet-stream";
  } else if (json !== undefined) {
    body = JSON.stringify(json);
    headers["Content-Type"] = "application/json";
  }
  let res: Response;
  try {
    res = await fetch(`/api/v1${path}`, { method: method ?? (body ? "POST" : "GET"), headers, body, credentials: "same-origin" });
  } catch {
    throw new ApiError(0, "The server can't be reached. Your change wasn't saved.");
  }
  if (res.ok) return res;
  let code = "";
  try {
    code = String(((await res.json()) as { error?: unknown }).error ?? "");
  } catch {
    /* not JSON: the status says enough */
  }
  if (res.status === 401) onSignedOut?.();
  throw new ApiError(res.status, res.status === 409 ? CONFLICT : code || `The server answered ${res.status}.`);
}

export async function send<T>(path: string, opts: Send = {}): Promise<T> {
  const res = await call(path, opts);
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

export async function sendForBlob(path: string): Promise<Blob> {
  return (await call(path, {})).blob();
}
