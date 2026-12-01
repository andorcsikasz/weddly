#!/usr/bin/env bun
/**
 * Weddly Claude CLI: talk to Claude straight from the terminal, about this repo.
 *
 * Calls the Anthropic Messages API directly (streaming, no SDK dependency).
 *
 *   bun run claude                              # interactive session
 *   bun run claude "why does X 404?"            # one-shot question
 *   bun run claude --file backend/src/server.ts "review this file"
 *   bun run claude --model claude-opus-5-5      # pick a model for this run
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
import { createInterface } from "node:readline/promises";

const API_URL = "https://api.anthropic.com/v1/messages";
const API_VERSION = "2023-06-01";
const DEFAULT_MODEL = "claude-sonnet-5-5";
const MAX_TOKENS = 8192;
// Messages kept in context. Trimmed in pairs so the list always opens with a user turn.
const MAX_HISTORY = 40;
const MAX_FILE_BYTES = 200_000;

const SYSTEM_PROMPT = `You are Claude, helping the Weddly team with their codebase.

Weddly is a wedding planning platform for couples, planners and vendors. Stack: a Bun + TypeScript backend (custom router, bun:sqlite, routes/ thin, domain/ thick) and a React + Vite frontend, with shared types in shared/. The team's engineering conventions are in CLAUDE.md at the repo root; the product spec is docs/blueprint.md.

Be precise. Cite file paths and line numbers when you refer to code. If you are unsure, say so instead of guessing.`;

interface Options {
  model: string;
  files: string[];
  oneShot: string | null;
}

interface Message {
  role: "user" | "assistant";
  content: string;
}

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

async function streamReply(
  apiKey: string,
  model: string,
  messages: Message[],
  onText: (chunk: string) => void,
): Promise<string> {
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
      messages,
    }),
  });
  if (!res.ok || !res.body) {
    throw new Error(`Anthropic API ${res.status}: ${await res.text()}`);
  }

  const decoder = new TextDecoder();
  let buffer = "";
  let full = "";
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
      const event = JSON.parse(data);
      if (event.type === "error") {
        throw new Error(`stream error: ${event.error?.message ?? "unknown"}`);
      }
      if (event.type === "content_block_delta" && event.delta?.type === "text_delta") {
        full += event.delta.text;
        onText(event.delta.text);
      }
    }
  }
  return full;
}

class Session {
  private history: Message[] = [];
  private pending: string[] = [];

  constructor(
    private readonly apiKey: string,
    public model: string,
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

  /** Sends one user turn, streams the reply to stdout, and records both sides. */
  async ask(question: string): Promise<void> {
    const content = [...this.pending, question].join("\n\n");
    this.pending = [];
    this.history.push({ role: "user", content });
    try {
      const reply = await streamReply(this.apiKey, this.model, this.history, (chunk) =>
        process.stdout.write(chunk),
      );
      process.stdout.write("\n");
      this.history.push({ role: "assistant", content: reply });
    } catch (err) {
      // Drop the unanswered turn so a retry does not send it twice.
      this.history.pop();
      throw err;
    }
    while (this.history.length > MAX_HISTORY) this.history.splice(0, 2);
  }
}

const HELP_TEXT = `Commands:
  /file <path>    attach a file to the next message
  /reset          forget the conversation so far
  /model [id]     show or switch the model
  /history        show how many messages are in context
  /help           this list
  /exit           leave (Ctrl-D also works)`;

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
      if (arg) {
        session.model = arg;
        console.log(`model: ${session.model}`);
      } else {
        console.log(`model: ${session.model}`);
      }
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

async function runInteractive(session: Session): Promise<void> {
  console.log(`Weddly Claude. Model: ${session.model}. Type /help for commands.`);
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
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
  } finally {
    rl.close();
  }
}

async function main(): Promise<void> {
  // Parse first so --help works without a key.
  const opts = parseArgs(process.argv.slice(2));
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) die("ANTHROPIC_API_KEY is not set. Add it to your shell or the repo .env.");

  const session = new Session(apiKey, opts.model);
  for (const file of opts.files) session.attach(file);

  if (opts.oneShot !== null) {
    await session.ask(opts.oneShot);
    return;
  }
  await runInteractive(session);
}

main().catch((err: unknown) => {
  die(`error: ${err instanceof Error ? err.message : String(err)}`);
});
