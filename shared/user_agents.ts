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

/** One message in an agent's chat. Tool calls are not shown as messages; `toolsUsed`
 *  says which of the couple's data the answer was read from. */
export interface AgentChatMessage {
  id: number;
  role: "user" | "assistant";
  content: string;
  toolsUsed: string[];
  createdAt: number;
}

/** What one send returns: the message the user just wrote, and the agent's answer. */
export interface AgentChatReply {
  userMessage: AgentChatMessage;
  assistantMessage: AgentChatMessage;
}

/** Read-only tools every agent gets. Listed here so the UI can say what an agent can see. */
export const AGENT_TOOL_NAMES = [
  "get_wedding_overview",
  "list_guests",
  "list_wedding_party",
  "list_suppliers",
  "list_budget_lines",
  "list_planning_items",
] as const;
