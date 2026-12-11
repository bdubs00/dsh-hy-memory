import * as React from "react";
import type {
  MemoryEntryView,
  SessionMemoryViewPayload,
} from "./types.js";

const h = React.createElement;

const NS = "dsh-hy-memory";
const STYLE_ID = "dsh-hy-memory-ui-style";
const API_PREFIX = "/api/dsh-hy-memory";
const MUTATION_HEADERS: Record<string, string> = {
  "content-type": "application/json",
  "x-dsh-hy-memory": "1",
};

interface ClientContext {
  slots?: {
    register(meta: Record<string, unknown>, render: (...args: any[]) => React.ReactNode): (() => void) | void;
    inject?(slotName: string, callback: () => (() => void) | void): (() => void) | void;
  };
  locale?: {
    register?(ns: string, dict: Record<string, Record<string, string>>): (() => void) | void;
    bind?(ns: string): (key: string) => string;
  };
  effect?(callback: () => void | (() => void), label?: string): (() => void) | void;
}

function resolveApiUrl(path: string): string {
  if (typeof path !== "string" || path.charAt(0) !== "/" || path.charAt(1) === "/") return path;
  if (typeof document === "undefined" || !document.baseURI) return path;
  try {
    const url = new URL(document.baseURI);
    if (!url.pathname.endsWith("/")) url.pathname += "/";
    return new URL(path.slice(1), url.href).href;
  } catch {
    return path;
  }
}

async function callApi<T = any>(subpath: string, init?: RequestInit): Promise<T> {
  const res = await fetch(resolveApiUrl(`${API_PREFIX}${subpath}`), {
    credentials: "same-origin",
    ...init,
  });
  const text = await res.text();
  let parsed: any;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`Unexpected response (HTTP ${res.status})`);
  }
  if (!res.ok || !parsed?.ok) {
    throw new Error(parsed?.error || `Request failed (HTTP ${res.status})`);
  }
  return parsed.data as T;
}

function formatAgo(ms?: number): string {
  if (!ms || !Number.isFinite(ms)) return "";
  const sec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (sec < 60) return "just now";
  if (sec < 3600) return `${Math.floor(sec / 60)}m ago`;
  if (sec < 86400) return `${Math.floor(sec / 3600)}h ago`;
  if (sec < 86400 * 30) return `${Math.floor(sec / 86400)}d ago`;
  return new Date(ms).toLocaleDateString();
}

const CSS = `
.dsh-hym-root{isolation:isolate;display:flex;flex-direction:column;overflow:hidden;height:100%;min-height:0;width:100%;box-sizing:border-box;color:var(--dsw-alias-label-primary,#ececec);background:var(--dsw-alias-bg-layer-1,#18181a);font-family:inherit}
.dsh-hym-bar{flex:none;display:flex;align-items:center;justify-content:space-between;gap:10px;min-height:38px;padding:6px 18px;border-bottom:0.5px solid var(--dsw-alias-border-l3,rgba(255,255,255,0.08));background:var(--dsw-alias-bg-layer-1,#18181a);flex-wrap:wrap}
.dsh-hym-pills{display:inline-flex;align-items:center;gap:3px;padding:2px;border-radius:8px;background:var(--dsw-alias-bg-layer-2,rgba(255,255,255,0.05))}
.dsh-hym-pill{height:24px;padding:0 10px;border-radius:6px;border:none;background:transparent;color:var(--dsw-alias-label-secondary,#9b9b9f);font-size:12px;font-weight:500;font-family:inherit;cursor:pointer;white-space:nowrap}
.dsh-hym-pill:hover{color:var(--dsw-alias-label-primary,#ececec)}
.dsh-hym-pill-on{background:var(--dsw-alias-bg-base,#111113);color:var(--dsw-alias-label-primary,#ececec);box-shadow:0 1px 2px rgba(0,0,0,0.22)}
.dsh-hym-tools{display:flex;align-items:center;gap:7px;flex-wrap:wrap}
.dsh-hym-filter{box-sizing:border-box;height:26px;width:185px;border-radius:6px;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,0.12));background:var(--dsw-alias-bg-layer-2,rgba(255,255,255,0.04));color:var(--dsw-alias-label-primary,#ececec);font-size:12px;font-family:inherit;padding:0 9px;outline:none}
.dsh-hym-filter:focus{border-color:var(--dsw-alias-brand-primary,#d97757)}
.dsh-hym-btn.dsh-hym-icon-btn{width:26px;padding:0;justify-content:center}
.dsh-hym-icon-btn svg{flex:none}
.dsh-hym-offline{padding:8px 12px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,0.12));color:var(--dsw-alias-label-secondary,#a0a0a5);font-size:12.5px;line-height:18px}
.dsh-hym-btn{height:26px;padding:0 10px;border-radius:6px;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,0.12));background:var(--dsw-alias-bg-layer-2,rgba(255,255,255,0.04));color:var(--dsw-alias-label-primary,#ececec);font-size:12px;font-weight:500;font-family:inherit;cursor:pointer;display:inline-flex;align-items:center;gap:5px;white-space:nowrap}
.dsh-hym-btn:hover:not(:disabled){background:var(--dsw-alias-bg-hover,rgba(255,255,255,0.08))}
.dsh-hym-btn:disabled{opacity:.45;cursor:not-allowed}
.dsh-hym-btn-pri{background:var(--dsw-alias-brand-primary,#d97757);border-color:transparent;color:#fff}
.dsh-hym-btn-pri:hover:not(:disabled){filter:brightness(1.08);background:var(--dsw-alias-brand-primary,#d97757)}
.dsh-hym-addbar{flex:none;display:flex;align-items:center;gap:8px;padding:9px 18px;border-bottom:0.5px solid var(--dsw-alias-border-l3,rgba(255,255,255,0.08));background:var(--dsw-alias-bg-layer-2,rgba(255,255,255,0.03));flex-wrap:wrap}
.dsh-hym-input{box-sizing:border-box;height:30px;border-radius:7px;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,0.14));background:var(--dsw-alias-bg-base,rgba(0,0,0,0.22));color:var(--dsw-alias-label-primary,#ececec);font-size:12.5px;font-family:inherit;padding:0 10px;outline:none}
.dsh-hym-input:focus{border-color:var(--dsw-alias-brand-primary,#d97757)}
.dsh-hym-scroll{flex:1 1 0;min-height:0;overflow-y:auto;padding:14px 18px calc(var(--dsh-composer-height, 152px) + 24px);display:flex;flex-direction:column;align-items:center}
.dsh-hym-inner{width:100%;max-width:860px;display:flex;flex-direction:column;gap:16px}
.dsh-hym-err{padding:8px 12px;border-radius:8px;background:rgba(239,68,68,0.12);border:1px solid rgba(239,68,68,0.28);color:#f87171;font-size:12.5px}
.dsh-hym-sec{display:flex;flex-direction:column;gap:7px}
.dsh-hym-sec-head{font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:.05em;color:var(--dsw-alias-label-tertiary,#8a8a8e);display:flex;align-items:center;justify-content:space-between}
.dsh-hym-row{display:flex;flex-direction:column;gap:6px;padding:10px 13px;border-radius:10px;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,0.08));background:var(--dsw-alias-bg-layer-2,rgba(255,255,255,0.025))}
.dsh-hym-row-recalled{border-color:rgba(217,119,87,0.3);background:rgba(217,119,87,0.06)}
.dsh-hym-row-top{display:flex;align-items:flex-start;justify-content:space-between;gap:12px}
.dsh-hym-text{font-size:13px;line-height:19px;color:var(--dsw-alias-label-primary,#ececec);white-space:pre-wrap;word-break:break-word;flex:1;min-width:0}
.dsh-hym-row-acts{display:flex;align-items:center;gap:4px;opacity:0;transition:opacity .12s;flex-shrink:0}
.dsh-hym-row:hover .dsh-hym-row-acts,.dsh-hym-row:focus-within .dsh-hym-row-acts{opacity:1}
.dsh-hym-act{height:22px;padding:0 7px;border-radius:5px;border:none;background:rgba(255,255,255,0.06);color:var(--dsw-alias-label-secondary,#a0a0a5);font-size:11px;cursor:pointer;font-family:inherit}
.dsh-hym-act:hover{color:var(--dsw-alias-label-primary,#ececec);background:rgba(255,255,255,0.12)}
.dsh-hym-act-del:hover{color:#f87171;background:rgba(239,68,68,0.15)}
.dsh-hym-meta{display:flex;align-items:center;flex-wrap:wrap;gap:6px;font-size:11px;color:var(--dsw-alias-label-tertiary,#8a8a8e)}
.dsh-hym-badge{padding:1px 6px;border-radius:4px;background:rgba(255,255,255,0.055);color:var(--dsw-alias-label-secondary,#a3a3a8);font-size:10.5px}
.dsh-hym-tag{color:var(--dsw-alias-label-tertiary,#8a8a8e);font-size:10.5px}
.dsh-hym-empty{padding:44px 20px;text-align:center;color:var(--dsw-alias-label-tertiary,#8a8a8e);font-size:13px;line-height:20px}
`;

function installStyles(): () => void {
  if (typeof document === "undefined") return () => {};
  if (!document.getElementById(STYLE_ID)) {
    const el = document.createElement("style");
    el.id = STYLE_ID;
    el.textContent = CSS;
    (document.head ?? document.documentElement).appendChild(el);
  }
  return () => {
    try {
      document.getElementById(STYLE_ID)?.remove();
    } catch {
      /* ignore */
    }
  };
}

function RefreshIcon() {
  return h(
    "svg",
    {
      width: 14,
      height: 14,
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      strokeWidth: 2,
      strokeLinecap: "round",
      strokeLinejoin: "round",
      "aria-hidden": "true",
    },
    h("path", { d: "M21 12a9 9 0 1 1-2.64-6.36" }),
    h("path", { d: "M21 3v6h-6" })
  );
}

function MemoryView(props: { sessionId?: string }) {
  const sessionId = props?.sessionId || "";

  const [payload, setPayload] = React.useState<SessionMemoryViewPayload | null>(null);
  const [scopeTab, setScopeTab] = React.useState<"all" | "workspace" | "agent" | "global">("all");
  const [filterText, setFilterText] = React.useState("");
  const [loading, setLoading] = React.useState(true);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const [showAdd, setShowAdd] = React.useState(false);
  const [newText, setNewText] = React.useState("");
  const [newScope, setNewScope] = React.useState<"workspace" | "agent" | "global">("workspace");

  const [editingId, setEditingId] = React.useState<string | null>(null);
  const [editDraft, setEditDraft] = React.useState("");

  const load = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await callApi<SessionMemoryViewPayload>(
        `/session?sessionId=${encodeURIComponent(sessionId)}&scope=all`
      );
      setPayload(data);
      setNewScope(
        data.scopes.workspace ? "workspace" : data.scopes.agent ? "agent" : "global"
      );
    } catch (err: any) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [sessionId]);

  React.useEffect(() => {
    void load();
  }, [load]);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newText.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const updated = await callApi<SessionMemoryViewPayload>("/store", {
        method: "POST",
        headers: MUTATION_HEADERS,
        body: JSON.stringify({
          sessionId,
          content: newText.trim(),
          scope: newScope,
        }),
      });
      setPayload(updated);
      setNewText("");
      setShowAdd(false);
    } catch (err: any) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSaveEdit = async (item: MemoryEntryView) => {
    if (!editDraft.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const updated = await callApi<SessionMemoryViewPayload>("/update", {
        method: "POST",
        headers: MUTATION_HEADERS,
        body: JSON.stringify({
          sessionId,
          id: item.id,
          content: editDraft.trim(),
          kind: item.kind as any,
          variant: item.variant ?? undefined,
        }),
      });
      setPayload(updated);
      setEditingId(null);
    } catch (err: any) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (item: MemoryEntryView) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const updated = await callApi<SessionMemoryViewPayload>("/delete", {
        method: "POST",
        headers: MUTATION_HEADERS,
        body: JSON.stringify({
          sessionId,
          id: item.id,
          kind: item.kind as any,
          variant: item.variant ?? undefined,
        }),
      });
      setPayload(updated);
    } catch (err: any) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleExtractNow = async () => {
    if (busy || !sessionId) return;
    setBusy(true);
    setError(null);
    try {
      const updated = await callApi<SessionMemoryViewPayload>("/extract-now", {
        method: "POST",
        headers: MUTATION_HEADERS,
        body: JSON.stringify({ sessionId }),
      });
      setPayload(updated);
    } catch (err: any) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const allMemories = payload?.memories ?? [];
  const filteredMemories = React.useMemo(() => {
    const q = filterText.trim().toLowerCase();
    return allMemories.filter((m) => {
      if (scopeTab === "workspace" && m.scopeKind !== "workspace") return false;
      if (scopeTab === "agent" && m.scopeKind !== "agent") return false;
      if (scopeTab === "global" && m.scopeKind !== "global") return false;
      if (q) {
        const hay = `${m.content} ${m.scopeLabel} ${m.layer} ${m.tags.join(" ")}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [allMemories, scopeTab, filterText]);

  const recalledFlat = React.useMemo(() => {
    const out: { item: MemoryEntryView; turn: number; elapsedMs: number }[] = [];
    const seen = new Set<string>();
    for (const rec of payload?.recalled ?? []) {
      for (const item of rec.items) {
        if (!seen.has(item.id)) {
          seen.add(item.id);
          out.push({ item, turn: rec.turn, elapsedMs: rec.elapsedMs });
        }
      }
    }
    return out;
  }, [payload?.recalled]);

  const scopes = payload?.scopes;
  const health = payload?.health;

  return h(
    "div",
    { className: "dsh-hym-root", "data-conversation-composer-overlay": "" },

    // Compact sticky toolbar matching Trajectory
    h(
      "div",
      { className: "dsh-hym-bar" },
      h(
        "div",
        { className: "dsh-hym-pills" },
        h(
          "button",
          {
            type: "button",
            className: `dsh-hym-pill ${scopeTab === "all" ? "dsh-hym-pill-on" : ""}`,
            onClick: () => setScopeTab("all"),
          },
          `All (${allMemories.length})`
        ),
        scopes?.workspace
          ? h(
              "button",
              {
                type: "button",
                title: scopes.workspace.detail,
                className: `dsh-hym-pill ${scopeTab === "workspace" ? "dsh-hym-pill-on" : ""}`,
                onClick: () => setScopeTab("workspace"),
              },
              `Workspace (${allMemories.filter((m) => m.scopeKind === "workspace").length})`
            )
          : null,
        scopes?.agent
          ? h(
              "button",
              {
                type: "button",
                className: `dsh-hym-pill ${scopeTab === "agent" ? "dsh-hym-pill-on" : ""}`,
                onClick: () => setScopeTab("agent"),
              },
              `${scopes.agent.label} (${allMemories.filter((m) => m.scopeKind === "agent").length})`
            )
          : null,
        h(
          "button",
          {
            type: "button",
            className: `dsh-hym-pill ${scopeTab === "global" ? "dsh-hym-pill-on" : ""}`,
            onClick: () => setScopeTab("global"),
          },
          `Global (${allMemories.filter((m) => m.scopeKind === "global").length})`
        )
      ),

      h(
        "div",
        { className: "dsh-hym-tools" },
        h("input", {
          className: "dsh-hym-filter",
          value: filterText,
          placeholder: "Filter memories…",
          onChange: (e: React.ChangeEvent<HTMLInputElement>) => setFilterText(e.target.value),
        }),
        sessionId
          ? h(
              "button",
              {
                type: "button",
                className: "dsh-hym-btn",
                title: "Look for new memories in this chat now. This also happens after every reply.",
                disabled: busy || !health?.ok,
                onClick: () => void handleExtractNow(),
              },
              busy ? "Scanning…" : "Scan chat"
            )
          : null,
        h(
          "button",
          {
            type: "button",
            className: "dsh-hym-btn dsh-hym-btn-pri",
            disabled: busy || !health?.ok,
            onClick: () => setShowAdd((v) => !v),
          },
          "Add"
        ),
        h(
          "button",
          {
            type: "button",
            className: "dsh-hym-btn dsh-hym-icon-btn",
            title: "Refresh",
            "aria-label": "Refresh",
            disabled: loading || busy,
            onClick: () => void load(),
          },
          h(RefreshIcon)
        )
      )
    ),

    // Inline 1-row Add Memory bar
    showAdd
      ? h(
          "form",
          { className: "dsh-hym-addbar", onSubmit: handleAdd },
          h("input", {
            className: "dsh-hym-input",
            style: { flex: 1, minWidth: 220 },
            autoFocus: true,
            disabled: busy,
            value: newText,
            placeholder: "Something to remember, such as a preference or a project convention",
            onChange: (e: React.ChangeEvent<HTMLInputElement>) => setNewText(e.target.value),
          }),
          h(
            "select",
            {
              className: "dsh-hym-input",
              value: newScope,
              disabled: busy,
              onChange: (e: React.ChangeEvent<HTMLSelectElement>) =>
                setNewScope(e.target.value as "workspace" | "agent" | "global"),
            },
            scopes?.workspace
              ? h("option", { value: "workspace" }, `Workspace (${scopes.workspace.label})`)
              : null,
            scopes?.agent ? h("option", { value: "agent" }, scopes.agent.label) : null,
            h("option", { value: "global" }, "Global")
          ),
          h(
            "button",
            { type: "submit", className: "dsh-hym-btn dsh-hym-btn-pri", disabled: busy || !newText.trim() },
            "Save"
          ),
          h(
            "button",
            { type: "button", className: "dsh-hym-btn", disabled: busy, onClick: () => setShowAdd(false) },
            "Cancel"
          )
        )
      : null,

    // Main Scrollable Ledger (clears floating composer automatically)
    h(
      "div",
      { className: "dsh-hym-scroll" },
      h(
        "div",
        { className: "dsh-hym-inner" },

        error ? h("div", { className: "dsh-hym-err" }, error) : null,

        health && !health.ok
          ? h(
              "div",
              { className: "dsh-hym-offline", title: health.error || undefined },
              "The memory service is offline. Chats work, but they do not save or recall memories until it is back."
            )
          : null,

        recalledFlat.length > 0
          ? h(
              "div",
              { className: "dsh-hym-sec" },
              h(
                "div",
                { className: "dsh-hym-sec-head" },
                h("span", null, `Used in this chat (${recalledFlat.length})`)
              ),
              recalledFlat.map(({ item }) =>
                h(
                  "div",
                  { key: `rec-${item.id}`, className: "dsh-hym-row dsh-hym-row-recalled" },
                  h("div", { className: "dsh-hym-text" }, item.content),
                  h(
                    "div",
                    { className: "dsh-hym-meta" },
                    h("span", { className: "dsh-hym-badge" }, item.scopeLabel)
                  )
                )
              )
            )
          : null,

        h(
          "div",
          { className: "dsh-hym-sec" },
          recalledFlat.length > 0
            ? h(
                "div",
                { className: "dsh-hym-sec-head" },
                h("span", null, `Saved (${filteredMemories.length})`)
              )
            : null,
          loading && allMemories.length === 0
            ? h("div", { className: "dsh-hym-empty" }, "Loading memories…")
            : filteredMemories.length === 0
              ? h(
                  "div",
                  { className: "dsh-hym-empty" },
                  filterText.trim()
                    ? "No memories match this filter."
                    : allMemories.length > 0
                      ? "No memories in this scope."
                      : "No memories yet. They are saved after each reply, or you can add one."
                )
              : filteredMemories.map((item) =>
                  h(
                    "div",
                    { key: item.id, className: "dsh-hym-row" },
                    editingId === item.id
                      ? h(
                          "div",
                          { style: { display: "flex", gap: 8, alignItems: "center" } },
                          h("input", {
                            className: "dsh-hym-input",
                            style: { flex: 1 },
                            value: editDraft,
                            disabled: busy,
                            autoFocus: true,
                            onChange: (e: React.ChangeEvent<HTMLInputElement>) => setEditDraft(e.target.value),
                            onKeyDown: (e: React.KeyboardEvent) => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                void handleSaveEdit(item);
                              } else if (e.key === "Escape") {
                                setEditingId(null);
                              }
                            },
                          }),
                          h(
                            "button",
                            {
                              type: "button",
                              className: "dsh-hym-btn dsh-hym-btn-pri",
                              disabled: busy || !editDraft.trim(),
                              onClick: () => void handleSaveEdit(item),
                            },
                            "Save"
                          ),
                          h(
                            "button",
                            {
                              type: "button",
                              className: "dsh-hym-btn",
                              disabled: busy,
                              onClick: () => setEditingId(null),
                            },
                            "Cancel"
                          )
                        )
                      : h(
                          "div",
                          { className: "dsh-hym-row-top" },
                          h("div", { className: "dsh-hym-text" }, item.content),
                          h(
                            "div",
                            { className: "dsh-hym-row-acts" },
                            h(
                              "button",
                              {
                                type: "button",
                                className: "dsh-hym-act",
                                onClick: () => {
                                  setEditingId(item.id);
                                  setEditDraft(item.content);
                                },
                              },
                              "Edit"
                            ),
                            h(
                              "button",
                              {
                                type: "button",
                                className: "dsh-hym-act dsh-hym-act-del",
                                disabled: busy,
                                onClick: () => void handleDelete(item),
                              },
                              "Delete"
                            )
                          )
                        ),
                    h(
                      "div",
                      { className: "dsh-hym-meta" },
                      scopeTab === "all" ? h("span", { className: "dsh-hym-badge" }, item.scopeLabel) : null,
                      item.tags.map((tag) => h("span", { key: tag, className: "dsh-hym-tag" }, `#${tag}`)),
                      item.createdAtMs ? h("span", { style: { marginLeft: "auto" } }, formatAgo(item.createdAtMs)) : null
                    )
                  )
                )
        )
      )
    )
  );
}

export const name = "dsh-hy-memory-client";
export const inject = ["slots", "locale"];

export function apply(ctx: ClientContext): void {
  const disposeStyle = installStyles();
  if (typeof ctx.effect === "function") {
    ctx.effect(() => disposeStyle, "dsh-hy-memory: styles");
  }

  const registerLocale = () =>
    ctx.locale?.register?.(NS, {
      en: { "view.memory": "Memory" },
      zh: { "view.memory": "记忆" },
    });

  if (typeof ctx.effect === "function") {
    ctx.effect(() => registerLocale(), "dsh-hy-memory: locale");
  } else {
    registerLocale();
  }

  const registerConversationTab = () =>
    ctx.slots?.register(
      {
        name: "conversation.view",
        id: "memory",
        order: 20, // Chat = 0, Trajectory = 10, Memory = 20
        locale: NS,
        label: () => ctx.locale?.bind?.(NS)?.("view.memory") || "Memory",
      },
      (ownerProps?: { sessionId?: string }) => h(MemoryView, { sessionId: ownerProps?.sessionId })
    );

  if (typeof ctx.slots?.inject === "function") {
    ctx.slots.inject("conversation.view", registerConversationTab);
  } else {
    registerConversationTab();
  }
}
