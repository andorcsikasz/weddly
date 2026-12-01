// Anthropic Messages API client for user-owned agents: one turn with tool use.
// Generic infra, no wedding domain in it. The caller supplies the API key, so the
// request is billed to whoever owns that key (bring-your-own-agent), not to the
// platform. Plain fetch, no SDK, like lib/ai.ts.
//
// A turn returns the raw content blocks, because the caller's loop has to see
// tool_use blocks and send tool_result blocks back. Failures throw AgentApiError
// with a stable `code`, and the domain layer maps that onto HTTP responses.

const API_URL = "https://api.anthropic.com/v1/messages";
const API_VERSION = "2023-06-01";
const TIMEOUT_MS = 60_000;

export type AgentBlock =
  | { type: "text"; text: string }
  | { type: "tool_use"; id: string; name: string; input: unknown }
  | { type: "tool_result"; tool_use_id: string; content: string; is_error?: boolean };

export interface AgentMessage {
  role: "user" | "assistant";
  content: string | AgentBlock[];
}

export interface AgentToolDef {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
}

export interface AgentTurn {
  content: AgentBlock[];
  stopReason: string | null;
}

export class AgentApiError extends Error {
  constructor(
    readonly code: "key_rejected" | "upstream_error" | "timeout" | "refused",
    message: string,
  ) {
    super(message);
  }
}

export interface AgentTurnRequest {
  apiKey: string;
  model: string;
  system: string;
  messages: AgentMessage[];
  tools: AgentToolDef[];
  maxTokens: number;
}

export async function runAgentTurn(req: AgentTurnRequest): Promise<AgentTurn> {
  let res: Response;
  try {
    res = await fetch(API_URL, {
      method: "POST",
      headers: {
        "x-api-key": req.apiKey,
        "anthropic-version": API_VERSION,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: req.model,
        max_tokens: req.maxTokens,
        system: req.system,
        messages: req.messages,
        tools: req.tools,
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    if (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")) {
      throw new AgentApiError("timeout", "The model took too long to answer.");
    }
    throw new AgentApiError("upstream_error", "Could not reach the model.");
  }

  if (res.status === 401 || res.status === 403) {
    throw new AgentApiError("key_rejected", "Anthropic rejected this API key.");
  }
  if (!res.ok) {
    throw new AgentApiError("upstream_error", `The model returned status ${res.status}.`);
  }

  const body = (await res.json().catch(() => null)) as {
    content?: AgentBlock[];
    stop_reason?: string;
  } | null;
  if (!body || !Array.isArray(body.content)) {
    throw new AgentApiError("upstream_error", "The model returned an unreadable answer.");
  }
  if (body.stop_reason === "refusal") {
    throw new AgentApiError("refused", "The model declined to answer this request.");
  }
  return { content: body.content, stopReason: body.stop_reason ?? null };
}
