export interface LoggerLike {
  info?(...args: unknown[]): void;
  warn?(...args: unknown[]): void;
  error?(...args: unknown[]): void;
}

export interface ConnectionFetchRegistration {
  path: string;
  methods: readonly ("GET" | "HEAD" | "POST")[];
  requestBody?: "buffered" | "streaming";
  fetch(req: Request): Promise<Response>;
}

export interface SessionEventLike {
  readonly seq: number;
  readonly type: string;
  readonly time?: number;
  readonly data: any;
}

export interface SessionLike {
  readonly id: string;
  readonly firstLifecycleSeq?: number;
  readonly header?: {
    readonly cwd?: string;
    readonly parentSession?: string;
    readonly origin?: string;
    readonly agentPreset?: string;
  };
  eventAt?(seq: number): SessionEventLike | undefined;
  snapshotEvents?(fromSeq?: number, toSeqExclusive?: number): readonly SessionEventLike[];
}

export interface AgentLike {
  readonly id: string;
  readonly session: SessionLike;
  readonly ctx?: HostContext;
}

export interface SessionsStoreLike {
  get?(sessionId: string): SessionLike | undefined;
}

export interface AgentsServiceLike {
  get?(sessionId: string): AgentLike | undefined;
}

export interface WorkspaceLike {
  readonly id: string;
  readonly path: string;
  readonly title?: string;
}

export interface WorkspaceRegistryLike {
  get?(id: string): WorkspaceLike | undefined;
  list?(): readonly WorkspaceLike[];
}

export interface ToolEnvironmentsLike {
  selectionOf?(session: SessionLike): { host: string; cwd: string } | undefined;
}

export interface AgentPresetRegistryLike {
  presetForSession?(session: SessionLike): string | undefined;
}

export interface WorkingDirectoryServiceLike {
  get?(session: SessionLike): string | undefined;
}

export interface ToolsServiceLike {
  register(definition: {
    readonly name: string;
    readonly description: string;
    readonly parameters: Record<string, unknown>;
    readonly output: {
      readonly schema: Record<string, unknown>;
      render(args: unknown, value: any): { type: "text"; text: string }[];
    };
    readonly environment?: "independent" | "bound" | "explicit";
    isConcurrencySafe?(args: unknown): boolean;
    execute(
      args: any,
      exec: {
        readonly agent?: AgentLike;
        readonly signal: AbortSignal;
      }
    ): Promise<any>;
  }): () => void;
}

export interface SystemPromptServiceLike {
  section?(options: {
    readonly name: string;
    readonly order: number | string;
    readonly interpolate?: boolean;
    readonly text: string | ((ctx: any) => string);
  }): () => void;
}

export interface HostContext {
  logger?: LoggerLike;
  connection?: {
    fetch?: {
      register(route: ConnectionFetchRegistration): () => void;
    };
  };
  sessions?: SessionsStoreLike;
  agents?: AgentsServiceLike;
  workspaceRegistry?: WorkspaceRegistryLike;
  toolEnvironments?: ToolEnvironmentsLike;
  agentPresets?: AgentPresetRegistryLike;
  workingDirectory?: WorkingDirectoryServiceLike;
  tools?: ToolsServiceLike;
  systemPrompt?: SystemPromptServiceLike;
  get?<T = unknown>(key: string): T | undefined;
  inject?(deps: readonly string[], callback: (ctx: HostContext) => void | (() => void)): () => void;
  effect?(callback: () => void | (() => void), label?: string): () => void;
  on?(event: string, listener: (...args: any[]) => any, options?: { prepend?: boolean }): () => void;
}
