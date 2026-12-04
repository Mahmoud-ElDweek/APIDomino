import type { IncomingMessage, ServerResponse } from "node:http";
import { redact } from "@api-dominoo/core";

/** Small helpers shared by the app endpoints (Vite plugin) and the backend page (`api-domino ui`). */

export function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const text = redact(JSON.stringify(body));
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(text);
}

export function sendText(res: ServerResponse, status: number, text: string, type = "text/plain; charset=utf-8"): void {
  res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store" });
  res.end(redact(text));
}

export function sendHtml(res: ServerResponse, html: string): void {
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
  res.end(html);
}

/**
 * Reads a request body, refusing anything over `maxBytes` with a 413. An oversized body is drained
 * (not kept) so the client gets the 413 instead of a connection reset.
 */
export function readBody(req: IncomingMessage, maxBytes: number): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    let tooLarge = false;
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > maxBytes) tooLarge = true;
      if (!tooLarge) chunks.push(c);
    });
    req.on("end", () => {
      if (tooLarge) reject(Object.assign(new Error(`Request body is larger than ${maxBytes} bytes.`), { status: 413 }));
      else resolve(Buffer.concat(chunks).toString("utf8"));
    });
    req.on("error", reject);
  });
}

/** Server-Sent Events: a set of open streams to push `update` events to. */
export class EventStreams {
  private readonly clients = new Set<ServerResponse>();

  open(req: IncomingMessage, res: ServerResponse, initial?: unknown): void {
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" });
    res.write(": api-domino\n\n");
    this.clients.add(res);
    if (initial !== undefined) this.sendTo(res, initial);
    const ping = setInterval(() => res.write(": ping\n\n"), 25_000);
    req.on("close", () => {
      clearInterval(ping);
      this.clients.delete(res);
    });
  }

  private sendTo(res: ServerResponse, data: unknown): void {
    res.write(`event: update\ndata: ${redact(JSON.stringify(data))}\n\n`);
  }

  broadcast(data: unknown): void {
    for (const res of this.clients) this.sendTo(res, data);
  }

  close(): void {
    for (const res of this.clients) res.end();
    this.clients.clear();
  }
}

/** True when the request comes from this machine. */
export function isLoopback(req: IncomingMessage): boolean {
  const a = req.socket.remoteAddress ?? "";
  return a === "127.0.0.1" || a === "::1" || a === "::ffff:127.0.0.1";
}

/** Bearer token from the Authorization header, if any. */
export function bearer(req: IncomingMessage): string | undefined {
  const h = req.headers.authorization;
  return h?.startsWith("Bearer ") ? h.slice(7).trim() : undefined;
}
