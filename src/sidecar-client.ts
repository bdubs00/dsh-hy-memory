import type { MemoryEntryView, SidecarHealth } from "./types.js";

const DEFAULT_SIDECAR_URL = process.env.DSH_HY_MEMORY_URL?.trim() || "http://127.0.0.1:8788";

export class HyMemorySidecarClient {
  readonly baseUrl: string;

  constructor(baseUrl = DEFAULT_SIDECAR_URL) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
  }

  private async request<T>(
    path: string,
    init: RequestInit,
    timeoutMs = 15_000,
    outerSignal?: AbortSignal
  ): Promise<T> {
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const signal = outerSignal ? AbortSignal.any([outerSignal, timeoutSignal]) : timeoutSignal;

    const res = await fetch(`${this.baseUrl}${path}`, {
      ...init,
      signal,
      headers: {
        "content-type": "application/json",
        ...(init.headers || {}),
      },
    });

    const text = await res.text();
    let parsed: any;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error(`Hy-Memory sidecar returned non-JSON (HTTP ${res.status})`);
    }
    if (!res.ok) {
      throw new Error(parsed?.detail || parsed?.error || `Hy-Memory sidecar HTTP ${res.status}`);
    }
    return parsed as T;
  }

  async health(): Promise<SidecarHealth> {
    try {
      return await this.request<SidecarHealth>("/health", { method: "GET" }, 3000);
    } catch (err: any) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async recall(
    params: {
      query: string;
      scopes: string[];
      workspacePath?: string;
      branch?: string;
      limit?: number;
      minScore?: number;
    },
    signal?: AbortSignal
  ): Promise<{ items: MemoryEntryView[]; elapsedMs: number }> {
    return this.request<{ items: MemoryEntryView[]; elapsedMs: number }>(
      "/recall",
      {
        method: "POST",
        body: JSON.stringify({
          query: params.query,
          scopes: params.scopes,
          workspacePath: params.workspacePath,
          branch: params.branch,
          limit: params.limit ?? 6,
          minScore: params.minScore ?? 0.38,
        }),
      },
      3500,
      signal
    );
  }

  async store(
    params: {
      content: string;
      scopeId: string;
      agentId?: string;
      sessionId?: string;
      tags?: string[];
    },
    signal?: AbortSignal
  ): Promise<{ ok: boolean; result?: any }> {
    return this.request<{ ok: boolean; result?: any }>(
      "/store",
      {
        method: "POST",
        body: JSON.stringify(params),
      },
      12_000,
      signal
    );
  }

  async ingest(
    params: {
      messages: { role: string; content: string }[];
      scopeId: string;
      agentId?: string;
      sessionId?: string;
      workspacePath?: string;
      branch?: string;
      hasTools?: boolean;
    },
    signal?: AbortSignal
  ): Promise<{ ok: boolean; result?: any }> {
    return this.request<{ ok: boolean; result?: any }>(
      "/ingest",
      {
        method: "POST",
        body: JSON.stringify(params),
      },
      60_000,
      signal
    );
  }

  async list(
    params: {
      scopes: string[];
      workspacePath?: string;
      limit?: number;
    },
    signal?: AbortSignal
  ): Promise<{ items: MemoryEntryView[]; total: number }> {
    const qs = new URLSearchParams({
      scopes: params.scopes.join(","),
      limit: String(params.limit ?? 120),
    });
    if (params.workspacePath) {
      qs.set("workspacePath", params.workspacePath);
    }
    return this.request<{ items: MemoryEntryView[]; total: number }>(
      `/list?${qs.toString()}`,
      { method: "GET" },
      10_000,
      signal
    );
  }

  async update(
    params: {
      id: string;
      content: string;
      kind?: "chat" | "experience" | "fact";
      variant?: "working" | "coding";
    },
    signal?: AbortSignal
  ): Promise<{ ok: boolean }> {
    return this.request<{ ok: boolean }>(
      "/update",
      {
        method: "POST",
        body: JSON.stringify(params),
      },
      15_000,
      signal
    );
  }

  async delete(
    params: {
      id: string;
      kind?: "chat" | "experience" | "fact";
      variant?: "working" | "coding";
    },
    signal?: AbortSignal
  ): Promise<{ ok: boolean }> {
    return this.request<{ ok: boolean }>(
      "/delete",
      {
        method: "POST",
        body: JSON.stringify(params),
      },
      10_000,
      signal
    );
  }
}
