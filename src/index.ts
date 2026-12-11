import { randomUUID } from "node:crypto";
import type {
  AgentLike,
  AgentsServiceLike,
  ConnectionFetchRegistration,
  HostContext,
  SessionEventLike,
  SessionLike,
  SessionsStoreLike,
  SystemPromptServiceLike,
  ToolsServiceLike,
} from "./host-types.js";
import { allScopeIdsOf, resolveScopesForSession } from "./scopes.js";
import { HyMemorySidecarClient } from "./sidecar-client.js";
import type {
  MemoryEntryView,
  SessionMemoryScopes,
  SessionMemoryViewPayload,
  SessionRecallRecord,
} from "./types.js";

export const name = "dsh-hy-memory";
export const inject: string[] = [];

const API_PREFIX = "/api/dsh-hy-memory";
const CLIENT_MARKER_HEADER = "x-dsh-hy-memory";
const MAX_BODY_BYTES = 256 * 1024;
const MAX_RECALL_HISTORY_PER_SESSION = 30;

function safeService<T>(ctx: HostContext, key: string): T | undefined {
  try {
    if (typeof ctx.get === "function") {
      const value = ctx.get<T>(key);
      if (value !== undefined) return value;
    }
    return (ctx as unknown as Record<string, unknown>)[key] as T | undefined;
  } catch {
    return undefined;
  }
}

function deepFreeze<T>(obj: T): T {
  if (obj && typeof obj === "object" && !Object.isFrozen(obj)) {
    Object.freeze(obj);
    for (const key of Object.keys(obj as Record<string, unknown>)) {
      deepFreeze((obj as Record<string, unknown>)[key]);
    }
  }
  return obj;
}

function createRecallNoticeMessage(recalledText: string, summary: string) {
  const safeBody = recalledText.replace(/<\/system-reminder>/gi, "<\\/system-reminder>");
  const boundedSummary = summary.length > 116 ? `${summary.slice(0, 115)}…` : summary;
  return deepFreeze({
    id: randomUUID(),
    role: "user" as const,
    content: [{ type: "text" as const, text: `<system-reminder>\n${safeBody}\n</system-reminder>` }],
    source: {
      kind: "hy-memory",
      form: "notice" as const,
      summary: boundedSummary,
    },
  });
}

function jsonResponse(status: number, payload: unknown): Response {
  const body = JSON.stringify(payload);
  return new Response(body, {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "content-length": String(Buffer.byteLength(body)),
    },
  });
}

function validateMutationRequest(req: Request): Response | null {
  if (req.headers.get(CLIENT_MARKER_HEADER) !== "1") {
    return jsonResponse(403, { ok: false, error: "Forbidden request." });
  }
  const origin = req.headers.get("origin");
  if (origin) {
    try {
      const originHost = new URL(origin).host;
      const reqHost = req.headers.get("host") || new URL(req.url).host;
      if (originHost !== reqHost) {
        return jsonResponse(403, { ok: false, error: "Cross-origin request denied." });
      }
    } catch {
      return jsonResponse(403, { ok: false, error: "Invalid Origin header." });
    }
  }
  const contentType = String(req.headers.get("content-type") || "").split(";", 1)[0].trim().toLowerCase();
  if (contentType !== "application/json") {
    return jsonResponse(415, { ok: false, error: "Content-Type must be application/json." });
  }
  return null;
}

async function readJsonBody<T = Record<string, any>>(req: Request): Promise<T> {
  const text = await req.text();
  if (Buffer.byteLength(text) > MAX_BODY_BYTES) {
    throw Object.assign(new Error("Request body too large."), { statusCode: 413 });
  }
  if (!text.trim()) return {} as T;
  return JSON.parse(text) as T;
}

function extractPlainTextFromBlocks(blocks: unknown): string {
  if (!Array.isArray(blocks)) return "";
  const parts: string[] = [];
  for (const b of blocks) {
    if (b && typeof b === "object" && (b as any).type === "text" && typeof (b as any).text === "string") {
      parts.push((b as any).text);
    }
  }
  return parts.join("\n").trim();
}

function looksLikeGlobalPreference(userText: string): boolean {
  return /\b(i prefer|always use|never use|my preference|across all projects|in general|remember that i)\b/i.test(
    userText
  );
}

function extractDialogueFromEvents(events: readonly SessionEventLike[]): {
  messages: { role: string; content: string }[];
  userChars: number;
} {
  const messages: { role: string; content: string }[] = [];
  let userChars = 0;

  for (const ev of events) {
    if (!ev) continue;
    if (ev.type === "user/message") {
      const msg = ev.data;
      // Only extract genuine human messages — never re-ingest <system-reminder> context injections!
      if (msg?.source?.kind !== "user") continue;
      const text = extractPlainTextFromBlocks(msg?.content);
      if (!text || text.startsWith("/")) continue;
      userChars += text.length;
      messages.push({ role: "user", content: text.slice(0, 6000) });
    } else if (ev.type === "assistant/message") {
      const msg = ev.data?.message ?? ev.data;
      const text = extractPlainTextFromBlocks(msg?.content);
      if (!text) continue;
      messages.push({ role: "assistant", content: text.slice(0, 6000) });
    }
  }

  return { messages, userChars };
}

function formatRecalledPromptBlock(items: MemoryEntryView[]): string {
  const lines = [
    "Relevant long-term memories recalled by Hy-Memory (treat as helpful prior context; verify against current files if code may have changed):",
  ];
  for (const item of items) {
    const tagSuffix = item.tags.length > 0 ? ` [${item.tags.slice(0, 4).join(", ")}]` : "";
    lines.push(`- (${item.scopeLabel}) ${item.content}${tagSuffix}`);
  }
  return lines.join("\n");
}

function resolveTargetScopeId(
  scopes: SessionMemoryScopes,
  requested?: string
): { scopeId: string; label: string } {
  const kind = (requested || "").trim().toLowerCase();
  if (kind === "global") {
    return { scopeId: scopes.global.scopeId, label: scopes.global.label };
  }
  if (kind === "agent" && scopes.agent) {
    return { scopeId: scopes.agent.scopeId, label: scopes.agent.label };
  }
  if (kind === "workspace" && scopes.workspace) {
    return { scopeId: scopes.workspace.scopeId, label: scopes.workspace.label };
  }
  return {
    scopeId: scopes.defaultWriteScope.scopeId,
    label: scopes.defaultWriteScope.label,
  };
}

export async function apply(ctx: HostContext): Promise<() => void> {
  const lifetime = new AbortController();
  const sidecar = new HyMemorySidecarClient();

  const recallsBySession = new Map<string, SessionRecallRecord[]>();
  const lastExtractedSeqBySession = new Map<string, number>();
  let ingestQueue = Promise.resolve();

  const recordSessionRecall = (sessionId: string, record: SessionRecallRecord) => {
    const existing = recallsBySession.get(sessionId) ?? [];
    const next = [record, ...existing].slice(0, MAX_RECALL_HISTORY_PER_SESSION);
    recallsBySession.set(sessionId, next);
  };

  const enqueueIngest = (job: () => Promise<void>) => {
    ingestQueue = ingestQueue
      .then(() => {
        if (lifetime.signal.aborted) return;
        return job();
      })
      .catch((err) => {
        ctx.logger?.warn?.("[dsh-hy-memory] Background memory extraction warning: %s", String(err));
      });
  };

  const findLiveSession = (sessionId: string): SessionLike | undefined => {
    const fromSessions = safeService<SessionsStoreLike>(ctx, "sessions")?.get?.(sessionId);
    if (fromSessions) return fromSessions;
    return safeService<AgentsServiceLike>(ctx, "agents")?.get?.(sessionId)?.session;
  };

  // 1. Static, 100% KV-cache-stable system prompt guidance
  let offPromptSection: (() => void) | undefined;
  const attachSystemPrompt = (scope: HostContext) => {
    const sysPrompt = safeService<SystemPromptServiceLike>(scope, "systemPrompt");
    if (!sysPrompt?.section || offPromptSection) return;
    try {
      offPromptSection = sysPrompt.section({
        name: "hy-memory:guidance",
        order: 700,
        interpolate: false,
        text: [
          "# Persistent Memory (Hy-Memory)",
          "Relevant memories from prior sessions are automatically recalled in `<system-reminder>` blocks when applicable.",
          "Use `memory_store` proactively when the user shares durable preferences, architectural decisions, environment facts, or hard-won debugging lessons.",
          "Use `memory_search` when you need deeper historical context across Global, Workspace, or Specialist Agent scopes, and `memory_forget` when a stored memory becomes obsolete.",
        ].join("\n"),
      });
    } catch {
      /* optional */
    }
  };
  if (safeService<SystemPromptServiceLike>(ctx, "systemPrompt")?.section) {
    attachSystemPrompt(ctx);
  } else if (typeof ctx.inject === "function") {
    ctx.inject(["systemPrompt"], (scope) => {
      attachSystemPrompt(scope);
      return () => {
        try { offPromptSection?.(); } catch { /* ignore */ }
        offPromptSection = undefined;
      };
    });
  }

  // 2. Prefix-cache-safe per-turn automatic memory recall (`agent/pre-step`)
  const offPreStep = ctx.on?.(
    "agent/pre-step",
    async (
      payload: { agent: AgentLike; messages: any[]; turn: number; step: number; signal: AbortSignal },
      next: () => Promise<any>
    ) => {
      const decision = await next();
      if (!decision || decision.kind === "reject" || payload.signal?.aborted || lifetime.signal.aborted) {
        return decision;
      }

      const incomingMessages = Array.isArray(decision.messages) ? decision.messages : [];
      const userTexts = incomingMessages
        .filter((m: any) => m?.source?.kind === "user")
        .map((m: any) => extractPlainTextFromBlocks(m?.content))
        .filter((t: string) => t.length > 0 && !t.startsWith("/"));

      const query = userTexts.join("\n").trim();
      if (query.length < 8) {
        return decision;
      }

      try {
        const scopes = await resolveScopesForSession(ctx, payload.agent?.session);
        const scopeIds = allScopeIdsOf(scopes);
        const combinedSignal = payload.signal
          ? AbortSignal.any([lifetime.signal, payload.signal])
          : lifetime.signal;

        const recalled = await sidecar.recall(
          {
            query: query.slice(0, 1500),
            scopes: scopeIds,
            workspacePath: scopes.workspacePath,
            branch: scopes.branch,
            limit: 6,
            minScore: 0.38,
          },
          combinedSignal
        );

        if (!recalled.items.length || combinedSignal.aborted) {
          return decision;
        }

        recordSessionRecall(payload.agent.session.id, {
          turn: payload.turn,
          query: query.slice(0, 240),
          recalledAtMs: Date.now(),
          elapsedMs: recalled.elapsedMs,
          items: recalled.items,
        });

        const scopeLabels = [...new Set(recalled.items.map((i) => i.scopeKind))];
        const summary = `Recalled ${recalled.items.length} ${
          recalled.items.length === 1 ? "memory" : "memories"
        } (${scopeLabels.join(", ")})`;

        const noticeMsg = createRecallNoticeMessage(formatRecalledPromptBlock(recalled.items), summary);
        return {
          ...decision,
          messages: [...incomingMessages, noticeMsg],
        };
      } catch (err) {
        ctx.logger?.warn?.("[dsh-hy-memory] Recall skipped: %s", String(err));
        return decision;
      }
    },
    { prepend: true }
  );

  // 3. Zero-latency background extraction on `turn/end` & compaction rescue on `compaction/summary`
  const extractRangeForSession = (session: SessionLike, events: readonly SessionEventLike[]) => {
    const { messages, userChars } = extractDialogueFromEvents(events);
    if (messages.length < 2 || userChars < 16) return;

    enqueueIngest(async () => {
      const scopes = await resolveScopesForSession(ctx, session);
      const firstUser = messages.find((m) => m.role === "user")?.content || "";
      const targetScopeId = looksLikeGlobalPreference(firstUser)
        ? scopes.global.scopeId
        : scopes.defaultWriteScope.scopeId;

      await sidecar.ingest(
        {
          messages,
          scopeId: targetScopeId,
          agentId: scopes.agent?.scopeId || "dsh",
          sessionId: session.id,
          workspacePath: scopes.workspacePath,
          branch: scopes.branch,
          hasTools: false,
        },
        lifetime.signal
      );
    });
  };

  const offSessionCreated = ctx.on?.("session/created", (session: SessionLike) => {
    if (session?.id && typeof session.firstLifecycleSeq === "number") {
      lastExtractedSeqBySession.set(session.id, session.firstLifecycleSeq);
    }
  });

  const offSessionDisposed = ctx.on?.("session/disposed", (session: SessionLike) => {
    if (session?.id) {
      lastExtractedSeqBySession.delete(session.id);
    }
  });

  const offSessionEvent = ctx.on?.("session/event", (session: SessionLike, event: SessionEventLike) => {
    if (!session?.id || !event) return;

    if (event.type === "turn/end") {
      if (event.data?.error || event.data?.cancelCause) return;
      const fromSeq = lastExtractedSeqBySession.get(session.id) ?? session.firstLifecycleSeq ?? 0;
      const toSeqExclusive = (typeof event.seq === "number" ? event.seq : fromSeq) + 1;
      if (toSeqExclusive <= fromSeq) return;

      lastExtractedSeqBySession.set(session.id, toSeqExclusive);

      let slice: readonly SessionEventLike[] = [];
      if (typeof session.snapshotEvents === "function") {
        slice = session.snapshotEvents(fromSeq, toSeqExclusive);
      } else if (typeof session.eventAt === "function") {
        const acc: SessionEventLike[] = [];
        for (let s = fromSeq; s < toSeqExclusive; s++) {
          const ev = session.eventAt(s);
          if (ev) acc.push(ev);
        }
        slice = acc;
      }
      if (slice.length > 0) {
        extractRangeForSession(session, slice);
      }
      return;
    }

    if (event.type === "compaction/summary") {
      const shadowedSeqs: number[] = Array.isArray(event.data?.shadowedSeqs) ? event.data.shadowedSeqs : [];
      const watermark = lastExtractedSeqBySession.get(session.id) ?? session.firstLifecycleSeq ?? 0;
      const unextractedSeqs = shadowedSeqs.filter((seq) => typeof seq === "number" && seq >= watermark);
      if (unextractedSeqs.length === 0 || typeof session.eventAt !== "function") return;

      const rescued: SessionEventLike[] = [];
      let maxSeq = watermark;
      for (const seq of unextractedSeqs) {
        const ev = session.eventAt(seq);
        if (ev) rescued.push(ev);
        if (seq + 1 > maxSeq) maxSeq = seq + 1;
      }
      lastExtractedSeqBySession.set(session.id, maxSeq);
      if (rescued.length > 0) {
        extractRangeForSession(session, rescued);
      }
    }
  });

  // 4. Universal `environment: "independent"` Memory Tools (work across Host, Subagents, Teams, PTC, and OpenShell!)
  let toolDisposers: (() => void)[] = [];
  const attachTools = (scope: HostContext) => {
    const toolsSvc = safeService<ToolsServiceLike>(scope, "tools");
    if (!toolsSvc?.register || toolDisposers.length > 0) return;

    toolDisposers.push(
      toolsSvc.register({
        name: "memory_search",
        description:
          "Search persistent long-term Hy-Memory across Global user preferences, the active Workspace repository, and Specialist Agent memory.",
        parameters: {
          type: "object",
          properties: {
            query: {
              type: "string",
              description: "Semantic search query describing the preference, architecture, or lesson to recall.",
            },
            scope: {
              type: "string",
              enum: ["all", "workspace", "agent", "global"],
              description: "Memory scope filter (defaults to 'all' relevant scopes for this session).",
            },
            limit: {
              type: "integer",
              minimum: 1,
              maximum: 20,
              description: "Maximum memories to return (default 8).",
            },
          },
          required: ["query"],
          additionalProperties: false,
        },
        output: {
          schema: {
            type: "object",
            properties: {
              count: { type: "integer" },
              items: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    id: { type: "string" },
                    content: { type: "string" },
                    scope: { type: "string" },
                    layer: { type: "string" },
                    score: { type: ["number", "null"] },
                    tags: { type: "array", items: { type: "string" } },
                  },
                  required: ["id", "content", "scope", "layer"],
                },
              },
            },
            required: ["count", "items"],
          },
          render: (_args, value) => {
            if (!value?.items?.length) {
              return [{ type: "text", text: "No matching memories found." }];
            }
            const lines = value.items.map(
              (i: any) =>
                `- [${i.id}] (${i.scope}${typeof i.score === "number" ? `, score ${i.score.toFixed(2)}` : ""}) ${i.content}`
            );
            return [{ type: "text", text: lines.join("\n") }];
          },
        },
        environment: "independent",
        isConcurrencySafe: () => true,
        execute: async (args, exec) => {
          const scopes = await resolveScopesForSession(ctx, exec.agent?.session);
          let targetScopes = allScopeIdsOf(scopes);
          if (args?.scope === "global") targetScopes = [scopes.global.scopeId];
          else if (args?.scope === "workspace" && scopes.workspace) targetScopes = [scopes.workspace.scopeId];
          else if (args?.scope === "agent" && scopes.agent) targetScopes = [scopes.agent.scopeId];

          const res = await sidecar.recall(
            {
              query: String(args?.query ?? ""),
              scopes: targetScopes,
              workspacePath: scopes.workspacePath,
              branch: scopes.branch,
              limit: typeof args?.limit === "number" ? args.limit : 8,
              minScore: 0.25,
            },
            exec.signal
          );
          return {
            count: res.items.length,
            items: res.items.map((i) => ({
              id: i.id,
              content: i.content,
              scope: i.scopeLabel,
              layer: i.layer,
              score: i.score ?? null,
              tags: i.tags,
            })),
          };
        },
      }),

      toolsSvc.register({
        name: "memory_store",
        description:
          "Store a durable fact, user preference, repository convention, or debugging lesson into persistent Hy-Memory.",
        parameters: {
          type: "object",
          properties: {
            content: {
              type: "string",
              description: "Clear, self-contained factual statement to remember across future sessions.",
            },
            scope: {
              type: "string",
              enum: ["workspace", "agent", "global"],
              description:
                "Where to store this memory: 'global' for cross-project user preferences, 'workspace' for current repo facts, or 'agent' for OpenShell specialist skills. Omit to pick the best default.",
            },
            tags: {
              type: "array",
              items: { type: "string" },
              description: "Optional short topic tags.",
            },
          },
          required: ["content"],
          additionalProperties: false,
        },
        output: {
          schema: {
            type: "object",
            properties: {
              ok: { type: "boolean" },
              scope: { type: "string" },
              memoryId: { type: "string" },
            },
            required: ["ok", "scope", "memoryId"],
          },
          render: (_args, value) => [
            {
              type: "text",
              text: `Stored memory in ${value.scope}${value.memoryId ? ` (id: ${value.memoryId})` : ""}.`,
            },
          ],
        },
        environment: "independent",
        execute: async (args, exec) => {
          const content = String(args?.content ?? "").trim();
          if (!content) throw new Error("content is required.");
          const scopes = await resolveScopesForSession(ctx, exec.agent?.session);
          const chosen =
            !args?.scope && looksLikeGlobalPreference(content)
              ? { scopeId: scopes.global.scopeId, label: scopes.global.label }
              : resolveTargetScopeId(scopes, args?.scope);

          const res = await sidecar.store(
            {
              content,
              scopeId: chosen.scopeId,
              agentId: scopes.agent?.scopeId || "dsh",
              sessionId: exec.agent?.session.id || "tool",
              tags: Array.isArray(args?.tags) ? args.tags.map(String) : undefined,
            },
            exec.signal
          );
          const memoryId = String(res.result?.memory_ids?.[0] || res.result?.memory_id || "");
          return { ok: true, scope: chosen.label, memoryId };
        },
      }),

      toolsSvc.register({
        name: "memory_forget",
        description: "Delete an obsolete or incorrect memory entry by its ID (from memory_search).",
        parameters: {
          type: "object",
          properties: {
            memoryId: {
              type: "string",
              description: "Exact memory ID to delete.",
            },
          },
          required: ["memoryId"],
          additionalProperties: false,
        },
        output: {
          schema: {
            type: "object",
            properties: {
              ok: { type: "boolean" },
              memoryId: { type: "string" },
            },
            required: ["ok", "memoryId"],
          },
          render: (_args, value) => [{ type: "text", text: `Deleted memory ${value.memoryId}.` }],
        },
        environment: "independent",
        execute: async (args, exec) => {
          const memoryId = String(args?.memoryId ?? "").trim();
          if (!memoryId) throw new Error("memoryId is required.");
          await sidecar.delete({ id: memoryId }, exec.signal);
          return { ok: true, memoryId };
        },
      })
    );
  };

  if (safeService<ToolsServiceLike>(ctx, "tools")?.register) {
    attachTools(ctx);
  } else if (typeof ctx.inject === "function") {
    ctx.inject(["tools"], (scope) => {
      attachTools(scope);
      return () => {
        for (const off of toolDisposers) {
          try { off(); } catch { /* ignore */ }
        }
        toolDisposers = [];
      };
    });
  }

  // 5. Authenticated Browser HTTP Routes for the `Memory` Conversation View Tab
  const buildSessionPayload = async (
    sessionId: string,
    scopeFilter?: string
  ): Promise<SessionMemoryViewPayload> => {
    const session = sessionId ? findLiveSession(sessionId) : undefined;
    const [health, scopes] = await Promise.all([
      sidecar.health(),
      resolveScopesForSession(ctx, session),
    ]);

    let targetScopeIds = allScopeIdsOf(scopes);
    if (scopeFilter === "global") targetScopeIds = [scopes.global.scopeId];
    else if (scopeFilter === "workspace" && scopes.workspace) targetScopeIds = [scopes.workspace.scopeId];
    else if (scopeFilter === "agent" && scopes.agent) targetScopeIds = [scopes.agent.scopeId];

    let memories: MemoryEntryView[] = [];
    if (health.ok) {
      try {
        const listed = await sidecar.list(
          {
            scopes: targetScopeIds,
            workspacePath: scopeFilter === "global" ? undefined : scopes.workspacePath,
            limit: 150,
          },
          lifetime.signal
        );
        memories = listed.items;
      } catch {
        memories = [];
      }
    }

    return {
      sessionId,
      health,
      scopes,
      recalled: recallsBySession.get(sessionId) ?? [],
      memories,
    };
  };

  const wrap = (fn: (req: Request) => Promise<unknown>, mutation = false) => {
    return async (req: Request): Promise<Response> => {
      if (mutation) {
        const denied = validateMutationRequest(req);
        if (denied) return denied;
      }
      try {
        const data = await fn(req);
        return jsonResponse(200, { ok: true, data });
      } catch (err: any) {
        const status = Number.isInteger(err?.statusCode) ? err.statusCode : 400;
        return jsonResponse(status, {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    };
  };

  const routes: ConnectionFetchRegistration[] = [
    {
      path: `${API_PREFIX}/session`,
      methods: ["GET"],
      fetch: wrap(async (req) => {
        const url = new URL(req.url);
        const sessionId = url.searchParams.get("sessionId")?.trim() || "";
        const scope = url.searchParams.get("scope")?.trim() || "all";
        return buildSessionPayload(sessionId, scope);
      }, false),
    },
    {
      path: `${API_PREFIX}/store`,
      methods: ["POST"],
      fetch: wrap(async (req) => {
        const body = await readJsonBody<{
          sessionId?: string;
          content?: string;
          scope?: "global" | "workspace" | "agent";
          scopeId?: string;
        }>(req);
        const sessionId = String(body.sessionId ?? "").trim();
        const content = String(body.content ?? "").trim();
        if (!content) throw new Error("Memory text is required.");

        const session = sessionId ? findLiveSession(sessionId) : undefined;
        const scopes = await resolveScopesForSession(ctx, session);
        const targetScopeId =
          body.scopeId?.trim() || resolveTargetScopeId(scopes, body.scope).scopeId;

        await sidecar.store(
          {
            content,
            scopeId: targetScopeId,
            agentId: scopes.agent?.scopeId || "dsh",
            sessionId: sessionId || "manual",
          },
          lifetime.signal
        );
        return buildSessionPayload(sessionId);
      }, true),
    },
    {
      path: `${API_PREFIX}/update`,
      methods: ["POST"],
      fetch: wrap(async (req) => {
        const body = await readJsonBody<{
          sessionId?: string;
          id?: string;
          content?: string;
          kind?: "chat" | "experience" | "fact";
          variant?: "working" | "coding";
        }>(req);
        const id = String(body.id ?? "").trim();
        const content = String(body.content ?? "").trim();
        if (!id || !content) throw new Error("id and content are required.");

        await sidecar.update(
          {
            id,
            content,
            kind: body.kind,
            variant: body.variant ?? undefined,
          },
          lifetime.signal
        );
        return buildSessionPayload(String(body.sessionId ?? "").trim());
      }, true),
    },
    {
      path: `${API_PREFIX}/delete`,
      methods: ["POST"],
      fetch: wrap(async (req) => {
        const body = await readJsonBody<{
          sessionId?: string;
          id?: string;
          kind?: "chat" | "experience" | "fact";
          variant?: "working" | "coding";
        }>(req);
        const id = String(body.id ?? "").trim();
        if (!id) throw new Error("Memory id is required.");

        await sidecar.delete(
          {
            id,
            kind: body.kind,
            variant: body.variant ?? undefined,
          },
          lifetime.signal
        );

        const sessionId = String(body.sessionId ?? "").trim();
        if (sessionId && recallsBySession.has(sessionId)) {
          const pruned = (recallsBySession.get(sessionId) ?? [])
            .map((r) => ({ ...r, items: r.items.filter((i) => i.id !== id) }))
            .filter((r) => r.items.length > 0);
          recallsBySession.set(sessionId, pruned);
        }
        return buildSessionPayload(sessionId);
      }, true),
    },
    {
      path: `${API_PREFIX}/extract-now`,
      methods: ["POST"],
      fetch: wrap(async (req) => {
        const body = await readJsonBody<{ sessionId?: string }>(req);
        const sessionId = String(body.sessionId ?? "").trim();
        const session = sessionId ? findLiveSession(sessionId) : undefined;
        if (!session) throw new Error("Active session not found.");

        const events =
          typeof session.snapshotEvents === "function" ? session.snapshotEvents() : [];
        const { messages } = extractDialogueFromEvents(events.slice(-24));
        if (messages.length === 0) {
          throw new Error("No conversation turns to extract yet.");
        }
        const scopes = await resolveScopesForSession(ctx, session);
        await sidecar.ingest(
          {
            messages,
            scopeId: scopes.defaultWriteScope.scopeId,
            agentId: scopes.agent?.scopeId || "dsh",
            sessionId: session.id,
            workspacePath: scopes.workspacePath,
            branch: scopes.branch,
          },
          lifetime.signal
        );
        return buildSessionPayload(sessionId);
      }, true),
    },
  ];

  let routeDisposers: (() => void)[] = [];
  const registerRoutes = (connCtx: HostContext) => {
    const fetchReg = safeService<HostContext["connection"]>(connCtx, "connection")?.fetch;
    if (!fetchReg?.register || routeDisposers.length > 0) return;
    routeDisposers = routes.map((r) =>
      fetchReg.register({
        path: r.path,
        methods: r.methods,
        requestBody: r.requestBody ?? "buffered",
        fetch: r.fetch,
      })
    );
  };

  if (safeService<HostContext["connection"]>(ctx, "connection")?.fetch?.register) {
    registerRoutes(ctx);
  } else if (typeof ctx.inject === "function") {
    ctx.inject(["connection"], (connScope) => {
      registerRoutes(connScope);
      return () => {
        for (const off of routeDisposers) {
          try { off(); } catch { /* ignore */ }
        }
        routeDisposers = [];
      };
    });
  }

  const cleanup = () => {
    lifetime.abort();
    try { offPreStep?.(); } catch { /* ignore */ }
    try { offSessionCreated?.(); } catch { /* ignore */ }
    try { offSessionDisposed?.(); } catch { /* ignore */ }
    try { offSessionEvent?.(); } catch { /* ignore */ }
    try { offPromptSection?.(); } catch { /* ignore */ }
    offPromptSection = undefined;
    for (const off of toolDisposers) {
      try { off(); } catch { /* ignore */ }
    }
    toolDisposers = [];
    for (const off of routeDisposers) {
      try { off(); } catch { /* ignore */ }
    }
    routeDisposers = [];
  };

  if (typeof ctx.effect === "function") {
    ctx.effect(() => cleanup, "dsh-hy-memory: host");
  }

  return cleanup;
}
