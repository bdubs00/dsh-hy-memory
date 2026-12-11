import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join, resolve, sep } from "node:path";
import { promisify } from "node:util";
import type {
  AgentPresetRegistryLike,
  HostContext,
  SessionLike,
  ToolEnvironmentsLike,
  WorkingDirectoryServiceLike,
  WorkspaceRegistryLike,
} from "./host-types.js";
import type { MemoryScopeDescriptor, SessionMemoryScopes } from "./types.js";

const execFileAsync = promisify(execFile);

function safeService<T>(ctx: HostContext, key: string): T | undefined {
  try {
    if (typeof ctx.get === "function") {
      const v = ctx.get<T>(key);
      if (v !== undefined) return v;
    }
    return (ctx as unknown as Record<string, unknown>)[key] as T | undefined;
  } catch {
    return undefined;
  }
}

function slugifyLabel(raw: string): string {
  return (
    raw
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 28) || "workspace"
  );
}

export function workspaceScopeForPath(wsPath: string, customTitle?: string): MemoryScopeDescriptor {
  const canonical = resolve(wsPath);
  const hash8 = createHash("sha256").update(canonical).digest("hex").slice(0, 8);
  const folderLabel = customTitle?.trim() || basename(canonical) || "workspace";
  const slug = slugifyLabel(basename(canonical) || folderLabel);
  return {
    scopeId: `ws__${slug}__${hash8}`,
    scopeKind: "workspace",
    label: folderLabel,
    detail: canonical,
  };
}

export function agentScopeForSlug(agentSlug: string): MemoryScopeDescriptor {
  const clean = slugifyLabel(agentSlug);
  return {
    scopeId: `ag__${clean}`,
    scopeKind: "agent",
    label: `Agent: ${clean}`,
    detail: `agent:${clean}`,
  };
}

async function detectGitBranch(dir: string): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
      cwd: dir,
      timeout: 2500,
    });
    const b = stdout.trim();
    return b && b !== "HEAD" ? b : undefined;
  } catch {
    return undefined;
  }
}

async function lookupOpenShellSessionAgentId(sessionId: string): Promise<string | undefined> {
  const dshHome = process.env.DSH_HOME?.trim() || join(homedir(), ".dsh");
  try {
    const raw = await readFile(join(dshHome, "agents", "sessions.json"), "utf8");
    const map = JSON.parse(raw) as Record<string, { agentId?: string }>;
    const id = map?.[sessionId]?.agentId;
    return typeof id === "string" && id.trim() ? id.trim() : undefined;
  } catch {
    return undefined;
  }
}

export async function resolveScopesForSession(
  ctx: HostContext,
  session: SessionLike | undefined
): Promise<SessionMemoryScopes> {
  const globalScope: MemoryScopeDescriptor = {
    scopeId: "global",
    scopeKind: "global",
    label: "Global",
    detail: "Shared across all Workspaces & Agents",
  };

  if (!session) {
    return {
      global: globalScope,
      defaultWriteScope: globalScope,
    };
  }

  const dshHome = process.env.DSH_HOME?.trim() || join(homedir(), ".dsh");
  const openShellAgentsWsRoot = resolve(dshHome, "agents", "workspaces");
  const defaultUnhomedSuffix = join("Documents", "deepseek-harness", "default-workspace");

  // 1. Detect Working Directory / Workspace path
  const wdSvc = safeService<WorkingDirectoryServiceLike>(ctx, "workingDirectory");
  const rawCwd = wdSvc?.get?.(session) || session.header?.cwd;
  const resolvedCwd = rawCwd ? resolve(rawCwd) : undefined;

  // 2. Detect OpenShell Specialist Agent identity
  let agentSlug: string | undefined;
  const presetSvc = safeService<AgentPresetRegistryLike>(ctx, "agentPresets");
  const presetId = presetSvc?.presetForSession?.(session) || session.header?.agentPreset;
  if (typeof presetId === "string" && presetId.startsWith("agent:")) {
    agentSlug = presetId.slice("agent:".length).trim() || undefined;
  }
  if (!agentSlug) {
    agentSlug = await lookupOpenShellSessionAgentId(session.id);
  }
  if (!agentSlug && resolvedCwd && resolvedCwd.startsWith(`${openShellAgentsWsRoot}${sep}`)) {
    const rel = resolvedCwd.slice(openShellAgentsWsRoot.length + 1);
    agentSlug = rel.split(sep)[0]?.trim() || undefined;
  }
  if (!agentSlug) {
    const toolEnvs = safeService<ToolEnvironmentsLike>(ctx, "toolEnvironments");
    const envHost = toolEnvs?.selectionOf?.(session)?.host;
    if (envHost && envHost.startsWith("ag-") && !envHost.startsWith("ag-ws-")) {
      agentSlug = envHost.slice(3);
    }
  }

  const agentScope = agentSlug ? agentScopeForSlug(agentSlug) : undefined;

  // 3. Determine Workspace scope (skip synthetic default-workspace and OpenShell agent home stub folders)
  let workspaceScope: MemoryScopeDescriptor | undefined;
  let workspacePath: string | undefined;
  let branch: string | undefined;

  const isAgentHomeStub = Boolean(resolvedCwd && resolvedCwd.startsWith(`${openShellAgentsWsRoot}${sep}`));
  const isDefaultScratch = Boolean(resolvedCwd && resolvedCwd.endsWith(defaultUnhomedSuffix));

  if (resolvedCwd && !isAgentHomeStub && !isDefaultScratch) {
    workspacePath = resolvedCwd;
    const wsReg = safeService<WorkspaceRegistryLike>(ctx, "workspaceRegistry");
    const matchedWs = wsReg?.list?.().find((w) => resolve(w.path) === resolvedCwd);
    workspaceScope = workspaceScopeForPath(resolvedCwd, matchedWs?.title);
    branch = await detectGitBranch(resolvedCwd);
  }

  const defaultWriteScope = workspaceScope ?? agentScope ?? globalScope;

  return {
    global: globalScope,
    ...(workspaceScope ? { workspace: workspaceScope } : {}),
    ...(agentScope ? { agent: agentScope } : {}),
    defaultWriteScope,
    ...(workspacePath ? { workspacePath } : {}),
    ...(branch ? { branch } : {}),
  };
}

export function allScopeIdsOf(scopes: SessionMemoryScopes): string[] {
  const ids = [scopes.global.scopeId];
  if (scopes.workspace) ids.push(scopes.workspace.scopeId);
  if (scopes.agent) ids.push(scopes.agent.scopeId);
  return [...new Set(ids)];
}
