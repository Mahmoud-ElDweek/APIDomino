import type { Report } from "@api-dominoo/core";

export interface Project {
  id: string;
  name: string;
  rootPath: string;
  config: string | null;
  createdAt: string;
}

export type AnalysisStatus = "queued" | "running" | "done" | "failed";

export interface AnalysisSummary {
  id: string;
  status: AnalysisStatus;
  baseName: string;
  headName: string;
  createdAt: string;
  finishedAt: string | null;
  error: string | null;
}

export interface ProjectWithAnalyses extends Project {
  analyses: AnalysisSummary[];
}

export interface Analysis extends AnalysisSummary {
  projectId: string;
  runTests: boolean;
  startedAt: string | null;
  report: Report | null;
  diagnostics: string[] | null;
}

/** Thin fetch wrapper around the API Domino HTTP API (apps/api). */
export function useApi() {
  const base = useRuntimeConfig().public.apiBase as string;

  async function request<T>(path: string, init?: RequestInit): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`${base}${path}`, init);
    } catch {
      throw new Error(`Cannot reach the API at ${base}. Is apps/api running?`);
    }
    const text = await res.text();
    const body = text ? (JSON.parse(text) as { message?: string | string[] }) : null;
    if (!res.ok) {
      const msg = body?.message;
      throw new Error(Array.isArray(msg) ? msg.join(", ") : msg || `HTTP ${res.status}`);
    }
    return body as T;
  }

  return {
    base,
    listProjects: () => request<Project[]>("/projects"),
    getProject: (id: string) => request<ProjectWithAnalyses>(`/projects/${id}`),
    createProject: (data: { name: string; rootPath: string; config?: string }) =>
      request<Project>("/projects", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) }),
    startAnalysis: (projectId: string, base: File, head: File, runTests: boolean) => {
      const form = new FormData();
      form.append("base", base, base.name);
      form.append("head", head, head.name);
      form.append("runTests", String(runTests));
      return request<{ id: string; status: AnalysisStatus }>(`/projects/${projectId}/analyses`, { method: "POST", body: form });
    },
    getAnalysis: (id: string) => request<Analysis>(`/analyses/${id}`),
  };
}
