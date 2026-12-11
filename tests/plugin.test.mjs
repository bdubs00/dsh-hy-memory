import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { apply } from "../lib/index.js";
import { agentScopeForSlug, resolveScopesForSession, workspaceScopeForPath } from "../lib/scopes.js";

test("3-tier scope derivation builds deterministic Global, Workspace, and OpenShell Agent scopes", async () => {
  const ws1 = workspaceScopeForPath("/home/bdubs/workspace/my-app", "My App");
  const ws2 = workspaceScopeForPath("/home/bdubs/workspace/my-app", "My App");
  assert.equal(ws1.scopeId, ws2.scopeId);
  assert.match(ws1.scopeId, /^ws__my-app__[0-9a-f]{8}$/);
  assert.equal(ws1.scopeKind, "workspace");

  const ag = agentScopeForSlug("research-coder");
  assert.equal(ag.scopeId, "ag__research-coder");
  assert.equal(ag.scopeKind, "agent");

  const resolved = await resolveScopesForSession(
    {
      agentPresets: { presetForSession: () => "agent:research-coder" },
    },
    {
      id: "sess-1",
      header: { cwd: "/home/bdubs/workspace/my-app", agentPreset: "agent:research-coder" },
    }
  );
  assert.equal(resolved.global.scopeId, "global");
  assert.equal(resolved.workspace?.scopeId, ws1.scopeId);
  assert.equal(resolved.agent?.scopeId, "ag__research-coder");
});

test("Host plugin runs prefix-cache-safe agent/pre-step recall, turn/end + compaction/summary extraction, independent tools, and sibling conversation.view tab", async () => {
  const origFetch = globalThis.fetch;
  const ingestedPayloads = [];
  const storedPayloads = [];

  try {
    globalThis.fetch = async (url, init) => {
      const u = String(url);
      if (u.endsWith("/health")) {
        return new Response(
          JSON.stringify({ ok: true, mode: "pro", llmModel: "Qwen4-35B-A3B", embedModel: "embeddinggemma-2" }),
          { status: 200 }
        );
      }
      if (u.endsWith("/recall")) {
        return new Response(
          JSON.stringify({
            elapsedMs: 28.4,
            items: [
              {
                id: "mem-1",
                content: "Always run tests with node --test.",
                layer: "l2_fact",
                kind: "chat",
                status: "active",
                score: 0.84,
                tags: ["testing"],
                agentId: "dsh",
                sessionId: "s0",
                createdAtMs: Date.now(),
                scopeId: "global",
                scopeKind: "global",
                scopeLabel: "Global",
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (u.endsWith("/ingest")) {
        ingestedPayloads.push(JSON.parse(init.body));
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (u.endsWith("/store")) {
        storedPayloads.push(JSON.parse(init.body));
        return new Response(JSON.stringify({ ok: true, result: { memory_ids: ["mem-new"] } }), { status: 200 });
      }
      if (u.includes("/list")) {
        return new Response(JSON.stringify({ items: [], total: 0 }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };

    const listeners = new Map();
    const tools = new Map();
    const routes = new Map();
    let promptSection = null;

    const mockSession = {
      id: "sess-abc",
      firstLifecycleSeq: 0,
      header: { cwd: "/home/bdubs/workspace/demo-repo", agentPreset: "agent:research-coder" },
      _events: [
        {
          seq: 0,
          type: "user/message",
          data: {
            id: "m1",
            role: "user",
            source: { kind: "user" },
            content: [{ type: "text", text: "We use pnpm workspaces and esbuild in this repo." }],
          },
        },
        {
          seq: 1,
          type: "assistant/message",
          data: {
            message: {
              id: "m2",
              role: "assistant",
              content: [{ type: "text", text: "Understood, I will use pnpm and esbuild." }],
            },
          },
        },
      ],
      snapshotEvents(from = 0, to = 2) {
        return this._events.slice(from, to);
      },
      eventAt(seq) {
        return this._events[seq];
      },
    };

    const dispose = await apply({
      sessions: { get: (id) => (id === mockSession.id ? mockSession : undefined) },
      systemPrompt: {
        section(opts) {
          promptSection = opts;
          return () => { promptSection = null; };
        },
      },
      tools: {
        register(def) {
          tools.set(def.name, def);
          return () => tools.delete(def.name);
        },
      },
      connection: {
        fetch: {
          register(r) {
            routes.set(r.path, r);
            return () => routes.delete(r.path);
          },
        },
      },
      on(event, fn) {
        listeners.set(event, fn);
        return () => listeners.delete(event);
      },
    });

    // 1. Static prompt section + 3 independent tools registered
    assert.ok(promptSection && promptSection.name === "hy-memory:guidance");
    assert.equal(tools.get("memory_search").environment, "independent");
    assert.equal(tools.get("memory_search").isConcurrencySafe({}), true);
    assert.equal(tools.get("memory_store").environment, "independent");
    assert.equal(tools.get("memory_forget").environment, "independent");

    // 2. agent/pre-step appends deep-frozen notice UserMessage without mutating prior turns
    const preStep = listeners.get("agent/pre-step");
    const userMsg = {
      id: "u1",
      role: "user",
      source: { kind: "user" },
      content: [{ type: "text", text: "How should I run tests in this plugin?" }],
    };
    const decision = await preStep(
      {
        agent: { id: mockSession.id, session: mockSession },
        messages: [userMsg],
        turn: 1,
        step: 1,
        signal: new AbortController().signal,
      },
      async () => ({ kind: "continue", messages: [userMsg] })
    );
    assert.equal(decision.messages.length, 2);
    const injected = decision.messages[1];
    assert.equal(Object.isFrozen(injected), true);
    assert.equal(injected.source.kind, "hy-memory");
    assert.equal(injected.source.form, "notice");
    assert.match(injected.source.summary, /Recalled 1 memory/);
    assert.match(injected.content[0].text, /<system-reminder>/);

    // 3. session/event turn/end triggers background extraction into Workspace scope
    const onSessionEvent = listeners.get("session/event");
    onSessionEvent(mockSession, { seq: 1, type: "turn/end", data: { turn: 1 } });
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(ingestedPayloads.length, 1);
    assert.match(ingestedPayloads[0].scopeId, /^ws__demo-repo__/);
    assert.equal(ingestedPayloads[0].messages.length, 2);

    // 4. Execute memory_store tool directly from an OpenShell agent session
    const storeOut = await tools.get("memory_store").execute(
      { content: "Prefer concise responses.", scope: "global" },
      { agent: { id: mockSession.id, session: mockSession }, signal: new AbortController().signal }
    );
    assert.equal(storeOut.ok, true);
    assert.equal(storeOut.scope, "Global");
    assert.equal(storedPayloads[0].scopeId, "global");

    // 5. Verify GET /api/dsh-hy-memory/session returns recalled history for the Memory tab
    const sessRes = await routes.get("/api/dsh-hy-memory/session").fetch(
      new Request(`http://localhost:3000/api/dsh-hy-memory/session?sessionId=${mockSession.id}`)
    );
    const sessJson = await sessRes.json();
    assert.equal(sessJson.ok, true);
    assert.equal(sessJson.data.recalled.length, 1);

    dispose();
    assert.equal(tools.size, 0);
    assert.equal(routes.size, 0);

    // 6. Verify bundled lib/client.js registers ONLY conversation.view (id: 'memory', order: 20)
    const clientCode = await readFile(new URL("../lib/client.js", import.meta.url), "utf8");
    let loaded = null;
    const origWin = globalThis.window;
    const origDoc = globalThis.document;
    try {
      globalThis.window = { __ModuleLoader__: { load: (e) => { loaded = e; } } };
      globalThis.document = {
        baseURI: "http://localhost:3000/",
        getElementById: () => null,
        createElement: () => ({ id: "", textContent: "", remove() {} }),
        head: { appendChild() {} },
      };
      new Function(clientCode)();
      const clientMod = loaded.factory((m) => {
        if (m === "react") {
          return {
            createElement: (...args) => ({ args }),
            useState: (v) => [v, () => {}],
            useEffect: () => {},
            useCallback: (fn) => fn,
            useMemo: (fn) => fn(),
          };
        }
        throw new Error(`Unexpected require: ${m}`);
      });

      const slots = [];
      clientMod.apply({
        slots: {
          inject: (_n, cb) => cb(),
          register: (meta) => {
            slots.push(meta);
            return () => {};
          },
        },
        locale: { register: () => () => {}, bind: () => () => "Memory" },
        effect: (cb) => cb(),
      });

      assert.equal(slots.length, 1);
      assert.equal(slots[0].name, "conversation.view");
      assert.equal(slots[0].id, "memory");
      assert.equal(slots[0].order, 20);
    } finally {
      globalThis.window = origWin;
      globalThis.document = origDoc;
    }
  } finally {
    globalThis.fetch = origFetch;
  }
});
