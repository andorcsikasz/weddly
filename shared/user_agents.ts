// Bring-your-own-agent contract: a user stores their own Anthropic API key and
// runs agents on it. The key itself never crosses this boundary; the only thing
// a client ever sees about it is `hint`, the last four characters.

/** Models a user may pick. One list, both sides read it. */
export const AGENT_MODELS = ["claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5"] as const;
export type AgentModel = (typeof AGENT_MODELS)[number];
export const DEFAULT_AGENT_MODEL: AgentModel = "claude-sonnet-5-5";

export interface AgentKeyStatus {
  configured: boolean;
  /** Last four characters of the key, for recognising it. Null when not configured. */
  hint: string | null;
}

export interface UserAgent {
  id: number;
  name: string;
  instructions: string;
  model: AgentModel;
  createdAt: number;
  updatedAt: number;
}

export interface UserAgentRun {
  id: number;
  agentId: number;
  prompt: string;
  output: string | null;
  status: "ok" | "error";
  errorCode: string | null;
  toolsUsed: string[];
  createdAt: number;
}

export interface UserAgentRunResult {
  runId: number;
  output: string;
  toolsUsed: string[];
}

/** Read-only tools every agent gets. Listed here so the UI can say what an agent can see. */
export const AGENT_TOOL_NAMES = [
  "get_wedding_overview",
  "list_guests",
  "list_budget_lines",
  "list_planning_items",
] as const;
