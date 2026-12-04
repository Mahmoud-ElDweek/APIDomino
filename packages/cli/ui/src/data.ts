import type { DashboardData } from "@api-dominoo/core";

/**
 * Where the dashboard gets its data:
 * - embedded in the page (<script id="api-domino-data">): a snapshot or a shared report.html;
 * - otherwise ./report.json next to the page, plus live updates from ./events (Server-Sent Events).
 */
export function embeddedData(): DashboardData | undefined {
  const el = document.getElementById("api-domino-data");
  if (!el?.textContent) return undefined;
  try {
    return JSON.parse(el.textContent) as DashboardData;
  } catch {
    return undefined;
  }
}

export async function fetchData(): Promise<DashboardData> {
  const res = await fetch("./report.json", { cache: "no-store" });
  if (!res.ok) throw new Error(`report.json answered HTTP ${res.status}`);
  return (await res.json()) as DashboardData;
}

/** Calls `onData` on every pushed update. Returns a stop function. */
export function subscribe(onData: (d: DashboardData) => void, onState: (live: boolean) => void): () => void {
  if (typeof EventSource === "undefined") return () => {};
  const es = new EventSource("./events");
  es.addEventListener("open", () => onState(true));
  es.addEventListener("error", () => onState(false));
  es.addEventListener("update", (e) => {
    try {
      onData(JSON.parse((e as MessageEvent<string>).data) as DashboardData);
    } catch {
      /* ignore a malformed message */
    }
  });
  return () => es.close();
}

/** "just now", "2 min ago", "3 h ago", "2 days ago". */
export function ago(iso: string | undefined, now = Date.now()): string {
  if (!iso) return "never";
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 30) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  const d = Math.round(s / 86400);
  return `${d} day${d === 1 ? "" : "s"} ago`;
}

/** Component name from a file path: "src/components/ProductDetails.vue" -> "ProductDetails". */
export function componentName(file: string): string {
  const base = file.split("/").pop() ?? file;
  return base.replace(/\.(vue|tsx?|jsx?|mts|cts)$/, "");
}
