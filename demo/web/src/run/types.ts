/** What the server sends: the kernel's own events, as engine.py reports them. */
type Call = { pid: number; req: number; op: string; target: string; tool_op?: string; detail: string };

export type Trace = { t: number } & (
  | { k: "boot"; recovered: boolean; processes: number }
  | { k: "os"; pid: number; os_pid: number }
  | { k: "proc"; pid: number; name: string; parent: number | null; state: string;
      waiting_on: string | null; grants: string[]; publishes: string[] | null;
      subscribes: string[] | null; journal: number; reason: string | null }
  | ({ k: "call" } & Call)
  | ({ k: "replay"; cost: number; tokens: number } & Call)
  | { k: "intent"; pid: number; req: number; target: string; intent: number }
  | { k: "courier"; key: string; os_pid: number; pid: number | null; req: number | null; target: string }
  | { k: "adopt"; pid: number; req: number; target: string; key: string }
  | { k: "journal"; pid: number; req: number; op: string; size: number; error: string | null; said: string }
  | { k: "model"; pid: number; model: string; tokens_in: number; tokens_out: number; cost: number;
      latency: number; ok: boolean; error: string | null }
  | { k: "tool"; pid: number; capability: string; op: string; path?: string; content: string | null }
  | { k: "event"; type: string; pid: number | null; woke: number[] }
  | { k: "log"; pid: number | null; kind: string; message: string }
  | { k: "ledger"; entries: { pid: number; req: number; op: string; said: string }[] }
  | { k: "approval"; pid: number; role: string; reason: string }
  | { k: "done"; state: string; reason: string | null; result: unknown; answer: string | null; files: string[] }
);

export type Message =
  | { type: "session"; sid: string; token: string; kernel: number; recovered: boolean; provider: string }
  | { type: "trace"; events: Trace[] }
  | { type: "crashed"; why: "stop" | "time"; code: number; kernel: number; agents: { pid: number; os_pid: number }[] }
  | { type: "courier"; key: string; state: string; os_pid: number | null }
  | { type: "copy"; copy: string; seal: string; final: boolean; bytes: number }
  | { type: "restored"; bytes: number }
  | { type: "finished"; code: number }
  | { type: "refused"; message: string }
  | { type: "error"; message: string; detail?: string };

/** Events the kernel announces about itself. The rest are the agents' own. */
export const KERNEL_EVENTS = new Set(["AgentFinished", "AgentFailed", "ToolCompleted",
  "HumanApproved", "MemoryUpdated", "ModelFinished", "TimerExpired", "FileCreated",
  "OutcomeAmbiguous", "ReplayDiverged"]);
