export type MemoryScopeKind = "global" | "workspace" | "agent" | "custom";

export interface MemoryScopeDescriptor {
  scopeId: string;
  scopeKind: MemoryScopeKind;
  label: string;
  detail?: string;
}

export interface SessionMemoryScopes {
  global: MemoryScopeDescriptor;
  workspace?: MemoryScopeDescriptor;
  agent?: MemoryScopeDescriptor;
  defaultWriteScope: MemoryScopeDescriptor;
  workspacePath?: string;
  branch?: string;
}

export interface MemoryEntryView {
  id: string;
  content: string;
  rawContent?: string;
  layer: string;
  kind: string;
  variant?: "working" | "coding" | null;
  status: string;
  score?: number | null;
  tags: string[];
  agentId: string;
  sessionId: string;
  createdAtMs: number;
  scopeId: string;
  scopeKind: MemoryScopeKind;
  scopeLabel: string;
}

export interface SessionRecallRecord {
  turn: number;
  query: string;
  recalledAtMs: number;
  elapsedMs: number;
  items: MemoryEntryView[];
}

export interface SidecarHealth {
  ok: boolean;
  mode?: string;
  llmModel?: string;
  embedModel?: string;
  embedDims?: number;
  llmBaseUrl?: string;
  error?: string;
}

export interface SessionMemoryViewPayload {
  sessionId: string;
  health: SidecarHealth;
  scopes: SessionMemoryScopes;
  recalled: SessionRecallRecord[];
  memories: MemoryEntryView[];
}
