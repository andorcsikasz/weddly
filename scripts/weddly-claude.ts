#!/usr/bin/env bun
/**
 * Weddly Claude CLI: talk to Claude straight from the terminal, about this repo
 * and the local dev database.
 *
 * Calls the Anthropic Messages API directly (streaming, no SDK dependency).
 *
 *   bun run claude                              # interactive session
 *   bun run claude "how many couples are there?"  # one-shot question
 *   bun run claude --file backend/src/server.ts "review this file"
 *   bun run claude --model claude-opus-5-5      # pick a model for this run
 *
 * Claude can call two tools against the LOCAL DEV database (backend/data/weddly.db):
 *   query_db  read-only SELECT
 *   write_db  INSERT / UPDATE / DELETE, shown to you and applied only after you type y
 *
 * Interactive commands:
 *   /file <path>    attach a file to the next message
 *   /reset          forget the conversation so far
 *   /model [id]     show or switch the model
 *   /history        show how many messages are in context
 *   /help, /exit
 *
 * Env:
 *   ANTHROPIC_API_KEY     required (Bun also reads it from the repo .env)
 *   WEDDLY_CLAUDE_MODEL   optional default model
 */

import { readFileSync, statSync } from "node:fs";
import { relative, resolve } from "node:path";
import { createInterface, type Interface } from "node:readline/promises";
import { DEV_DB_PATH, runQuery, runWrites } from "./weddly-claude-db";

const API_URL = "https://api.anthropic.com/v1/messages";
const API_VERSION = "2023-06-01";
const DEFAULT_MODEL = "claude-sonnet-5-5";
const MAX_TOKENS = 8192;
// Messages kept in context. Trimmed from the front, always back to a plain user turn.
const MAX_HISTORY = 40;
// Upper bound on tool round-trips for one question, so a confused model cannot loop forever.
const MAX_TOOL_STEPS = 12;
const MAX_FILE_BYTES = 200_000;

const SYSTEM_PROMPT = `You are Claude, helping the Weddly team with their codebase and their local development database.

Weddly is a wedding planning platform for couples, planners and vendors. Stack: a Bun + TypeScript backend (custom router, bun:sqlite, routes/ thin, domain/ thick) and a React + Vite frontend, with shared types in shared/. The team's engineering conventions are in CLAUDE.md at the repo root; the product spec is docs/blueprint.md.

You have two database tools for the LOCAL DEV SQLite database only:
- query_db: one read-only SELECT (or WITH / EXPLAIN / table_info PRAGMA). Use sqlite_master to discover tables and columns.
- write_db: a batch of INSERT / UPDATE / DELETE statements. The operator sees the SQL and must confirm it before anything is written. Use bound-looking literal values, one statement per array item, and always give a short reason. UPDATE and DELETE need a WHERE clause. Never touch users, sessions, tokens or billing tables, and never UPDATE or DELETE audit_log (it is append-only). Schema changes are not possible from here.
- Before writing, query first to confirm the rows you mean and their current values. If a write is refused or declined, say so and do not retry the same statement.

Be precise. Cite file paths and line numbers for code. If you are unsure, say so instead of guessing.`;

interface Options {
  model: string;
  files: string[];
  oneShot: string | null;
}

type Block =
  | { type: "text"; text: string }
  | { type: "tool_use"; id: string; name: string; input: unknown }
  | { type: "tool_result"; tool_use_id: string; content: string; is_error?: boolean };

interface Message {
  role: "user" | "assistant";
  content: string | Block[];
}

const TOOLS = [
  {
    name: "query_db",
    description:
      "Run one read-only SQL statement against the local dev database and return the rows as JSON (max 200 rows). Allowed: SELECT, WITH, EXPLAIN, and table_info / index_list / foreign_key_list PRAGMAs.",
    input_schema: {
      type: "object",
      properties: { sql: { type: "string", description: "A single read-only SQL statement." } },
      required: ["sql"],
    },
  },
  {
    name: "write_db",
    description:
      "Propose a batch of INSERT / UPDATE / DELETE statements on the local dev database. The operator reviews the exact SQL and must approve it; the batch is atomic (all or nothing).",
    input_schema: {
      type: "object",
      properties: {
        reason: { type: "string", description: "Why these rows should change, in one sentence." },
        statements: {
          type: "array",
          items: { type: "string" },
          description: "One SQL statement per item.",
        },
      },
      required: ["reason", "statements"],
    },
  },
];

function die(message: string): never {
  console.error(message);
  process.exit(1);
}

function printHelp(): void {
  console.log(`Weddly Claude CLI

Usage:
  bun run claude [options] [question...]

Options:
  --model <id>    model to use (default: $WEDDLY_CLAUDE_MODEL or ${DEFAULT_MODEL})
  --file <path>   attach a file to the first message (repeatable)
  -h, --help      show this help

Database: Claude can query and (after your confirmation) write the LOCAL DEV database
at ${DEV_DB_PATH}. Production is not reachable from this tool.

With no question, starts an interactive session. Type /help inside it for commands.`);
}

function requireValue(argv: string[], index: number, flag: string): string {
  const value = argv[index];
  if (value === undefined || value.startsWith("--")) die(`${flag} needs a value`);
  return value;
}

function parseArgs(argv: string[]): Options {
  const opts: Options = {
    model: process.env.WEDDLY_CLAUDE_MODEL || DEFAULT_MODEL,
    files: [],
    oneShot: null,
  };
  const words: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    if (arg === "--model") {
      opts.model = requireValue(argv, ++i, arg);
    } else if (arg === "--file") {
      opts.files.push(requireValue(argv, ++i, arg));
    } else if (arg === "-h" || arg === "--help") {
      printHelp();
      process.exit(0);
    } else {
      words.push(arg);
    }
  }
  if (words.length > 0) opts.oneShot = words.join(" ");
  return opts;
}

/** Reads a file relative to the current directory and wraps it in a fenced block. */
function loadAttachment(path: string): string {
  const abs = resolve(process.cwd(), path);
  let size: number;
  try {
    const stat = statSync(abs);
    if (!stat.isFile()) throw new Error("not a regular file");
    size = stat.size;
  } catch (err) {
    throw new Error(`cannot attach ${path}: ${(err as Error).message}`);
  }
  if (size > MAX_FILE_BYTES) {
    throw new Error(`${path} is ${size} bytes; the limit is ${MAX_FILE_BYTES}`);
  }
  const text = readFileSync(abs, "utf8");
  // Pick a fence longer than any backtick run inside the file, so it cannot close early.
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  const label = relative(process.cwd(), abs) || path;
  return `File: ${label}\n${fence}\n${text}\n${fence}`;
}

interface StreamResult {
  content: Block[];
  stopReason: string | null;
}

async function streamReply(
  apiKey: string,
  model: string,
  messages: Message[],
  onText: (chunk: string) => void,
): Promise<StreamResult> {
  const res = await fetch(API_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": API_VERSION,
    },
    body: JSON.stringify({
      model,
      max_tokens: MAX_TOKENS,
      stream: true,
      system: SYSTEM_PROMPT,
      tools: TOOLS,
      messages,
    }),
  });
  if (!res.ok || !res.body) {
    throw new Error(`Anthropic API ${res.status}: ${await res.text()}`);
  }

  // Per content block: the block being built, plus the partial JSON of a tool's input.
  const blocks: { block: Block; partialJson: string }[] = [];
  let stopReason: string | null = null;
  const decoder = new TextDecoder();
  let buffer = "";

  const handleEvent = (event: any) => {
    switch (event.type) {
      case "error":
        throw new Error(`stream error: ${event.error?.message ?? "unknown"}`);
      case "content_block_start": {
        const cb = event.content_block;
        if (cb.type === "text") {
          blocks[event.index] = { block: { type: "text", text: cb.text ?? "" }, partialJson: "" };
        } else if (cb.type === "tool_use") {
          blocks[event.index] = {
            block: { type: "tool_use", id: cb.id, name: cb.name, input: {} },
            partialJson: "",
          };
        }
        break;
      }
      case "content_block_delta": {
        const entry = blocks[event.index];
        if (!entry) break;
        if (event.delta?.type === "text_delta" && entry.block.type === "text") {
          entry.block.text += event.delta.text;
          onText(event.delta.text);
        } else if (event.delta?.type === "input_json_delta") {
          entry.partialJson += event.delta.partial_json;
        }
        break;
      }
      case "message_delta":
        if (event.delta?.stop_reason) stopReason = event.delta.stop_reason;
        break;
    }
  };

  for await (const chunk of res.body) {
    buffer += decoder.decode(chunk, { stream: true });
    let newline = buffer.indexOf("\n");
    while (newline !== -1) {
      const line = buffer.slice(0, newline).trimEnd();
      buffer = buffer.slice(newline + 1);
      newline = buffer.indexOf("\n");
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (!data) continue;
      handleEvent(JSON.parse(data));
    }
  }

  const content: Block[] = [];
  for (const entry of blocks) {
    if (!entry) continue;
    if (entry.block.type === "tool_use") {
      entry.block.input = entry.partialJson ? JSON.parse(entry.partialJson) : {};
    }
    content.push(entry.block);
  }
  return { content, stopReason };
}

/** Runs one tool call and returns the text (and error flag) that goes back to Claude. */
async function runTool(
  block: Extract<Block, { type: "tool_use" }>,
  confirm: (summary: string) => Promise<boolean>,
): Promise<{ text: string; isError: boolean }> {
  const input = (block.input ?? {}) as Record<string, unknown>;
  try {
    if (block.name === "query_db") {
      const sql = String(input.sql ?? "");
      console.log(`\n  · query_db: ${sql.replace(/\s+/g, " ").slice(0, 160)}`);
      return { text: runQuery(sql), isError: false };
    }
    if (block.name === "write_db") {
      const statements = Array.isArray(input.statements) ? input.statements.map(String) : [];
      const reason = String(input.reason ?? "(no reason given)");
      console.log(`\n  · write_db: ${reason}`);
      const text = await runWrites(statements, (summary) => confirm(`${reason}\n${summary}`));
      return { text, isError: false };
    }
    return { text: `unknown tool ${block.name}`, isError: true };
  } catch (err) {
    return { text: (err as Error).message, isError: true };
  }
}

class Session {
  private history: Message[] = [];
  private pending: string[] = [];

  constructor(
    private readonly apiKey: string,
    public model: string,
    private readonly confirm: (summary: string) => Promise<boolean>,
  ) {}

  attach(path: string): void {
    this.pending.push(loadAttachment(path));
  }

  reset(): void {
    this.history = [];
    this.pending = [];
  }

  get size(): number {
    return this.history.length;
  }

  /** Sends one user turn, runs any tool calls, streams the reply, and records everything. */
  async ask(question: string): Promise<void> {
    const start = this.history.length;
    const content = [...this.pending, question].join("\n\n");
    this.pending = [];
    this.history.push({ role: "user", content });
    try {
      for (let step = 0; step < MAX_TOOL_STEPS; step++) {
        const result = await streamReply(this.apiKey, this.model, this.history, (chunk) =>
          process.stdout.write(chunk),
        );
        this.history.push({ role: "assistant", content: result.content });

        const toolCalls = result.content.filter(
          (b): b is Extract<Block, { type: "tool_use" }> => b.type === "tool_use",
        );
        if (result.stopReason !== "tool_use" || toolCalls.length === 0) break;

        const results: Block[] = [];
        for (const call of toolCalls) {
          const outcome = await runTool(call, this.confirm);
          results.push({
            type: "tool_result",
            tool_use_id: call.id,
            content: outcome.text,
            is_error: outcome.isError,
          });
        }
        this.history.push({ role: "user", content: results });
        process.stdout.write("\n");
      }
      process.stdout.write("\n");
    } catch (err) {
      // Drop the unfinished turn so a retry does not send it twice.
      this.history.length = start;
      throw err;
    }
    this.trim();
  }

  /** Drop the oldest turns until the list is short enough and starts with a plain user message. */
  private trim(): void {
    while (this.history.length > MAX_HISTORY) {
      const next = this.history.findIndex(
        (m, i) => i > 0 && m.role === "user" && typeof m.content === "string",
      );
      if (next === -1) break;
      this.history.splice(0, next);
    }
  }
}

const HELP_TEXT = `Commands:
  /file <path>    attach a file to the next message
  /reset          forget the conversation so far
  /model [id]     show or switch the model
  /history        show how many messages are in context
  /help           this list
  /exit           leave (Ctrl-D also works)

Claude can read the dev database with query_db. Writes go through write_db,
which shows you the SQL and waits for y before anything changes.`;

/** Returns false when the session should end. */
async function handleCommand(line: string, session: Session): Promise<boolean> {
  const [command = "", ...args] = line.split(/\s+/);
  const arg = args.join(" ");
  switch (command) {
    case "/exit":
    case "/quit":
      return false;
    case "/reset":
      session.reset();
      console.log("conversation cleared");
      break;
    case "/model":
      if (arg) session.model = arg;
      console.log(`model: ${session.model}`);
      break;
    case "/file":
      if (!arg) {
        console.log("usage: /file <path>");
        break;
      }
      try {
        session.attach(arg);
        console.log(`attached ${arg} to the next message`);
      } catch (err) {
        console.log((err as Error).message);
      }
      break;
    case "/history":
      console.log(`${session.size} messages in context`);
      break;
    case "/help":
      console.log(HELP_TEXT);
      break;
    default:
      console.log(`unknown command ${command}. Type /help.`);
  }
  return true;
}

/**
 * Asks the operator a yes/no question on the terminal. Anything other than an explicit
 * "y" or "yes" is a no, and a closed input counts as a no.
 */
function makeConfirm(rl: Interface): (summary: string) => Promise<boolean> {
  return async (summary) => {
    console.log(`\n${summary}`);
    try {
      const answer = (await rl.question("Apply? [y/N] ")).trim().toLowerCase();
      return answer === "y" || answer === "yes";
    } catch {
      return false;
    }
  };
}

async function runInteractive(session: Session, rl: Interface): Promise<void> {
  console.log(
    `Weddly Claude. Model: ${session.model}. Dev DB: ${DEV_DB_PATH}. Type /help for commands.`,
  );
  while (true) {
    let line: string;
    try {
      line = (await rl.question("\nyou> ")).trim();
    } catch {
      break; // Ctrl-D or Ctrl-C closes the prompt
    }
    if (!line) continue;
    if (line.startsWith("/")) {
      if (!(await handleCommand(line, session))) break;
      continue;
    }
    try {
      await session.ask(line);
    } catch (err) {
      console.error(`\nerror: ${(err as Error).message}`);
    }
  }
}

async function main(): Promise<void> {
  // Parse first so --help works without a key.
  const opts = parseArgs(process.argv.slice(2));
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) die("ANTHROPIC_API_KEY is not set. Add it to your shell or the repo .env.");

  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const session = new Session(apiKey, opts.model, makeConfirm(rl));
    for (const file of opts.files) session.attach(file);

    if (opts.oneShot !== null) {
      await session.ask(opts.oneShot);
      return;
    }
    await runInteractive(session, rl);
  } finally {
    rl.close();
  }
}

main().catch((err: unknown) => {
  die(`error: ${err instanceof Error ? err.message : String(err)}`);
});
