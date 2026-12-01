/**
 * Database access for the Weddly Claude CLI.
 *
 * Only the LOCAL DEV database is reachable from here: backend/data/weddly.db.
 * The path is fixed in this file, not taken from the environment, so a stray
 * DB_PATH or a copied-in production URL cannot point the tool at live data.
 *
 * Reads run on a read-only connection. Writes are INSERT / UPDATE / DELETE only,
 * each must pass checkWriteStatement(), and the whole batch runs in one
 * transaction after the operator confirms it in the terminal.
 */

import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Database } from "bun:sqlite";

export const DEV_DB_PATH = fileURLToPath(new URL("../backend/data/weddly.db", import.meta.url));

const MAX_ROWS = 200;
const MAX_RESULT_CHARS = 40_000;

/** Tables no tool may write to: credentials, sessions, billing and mail state. */
const DENY_WRITE_TABLES = new Set([
  "users",
  "sessions",
  "pending_signups",
  "verified_visitor_sessions",
  "billing_control",
  "payment_launch_control",
  "stripe_webhook_events",
  "stripe_webhook_deliveries",
  "email_dispatches",
  "email_optouts",
  "admin_email_send_dedupe",
  "sqlite_sequence",
]);

/** Remove string literals and comments so checks see only SQL structure. */
function stripLiteralsAndComments(sql: string): string {
  return sql
    .replace(/--[^\n]*/g, " ")
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/'(?:[^']|'')*'/g, "''");
}

/** A single statement only. A trailing semicolon is fine; anything after one is not. */
function assertSingleStatement(sql: string): string {
  const trimmed = sql.trim().replace(/;\s*$/, "");
  if (/;/.test(stripLiteralsAndComments(trimmed))) {
    throw new Error("send one statement at a time (found a second statement)");
  }
  return trimmed;
}

/** Throws with a reason when a read-only query is not safe to run. */
export function checkReadStatement(sql: string): void {
  const stripped = stripLiteralsAndComments(sql).trim();
  const allowed =
    /^(SELECT|WITH|EXPLAIN|PRAGMA\s+(table_info|table_list|index_list|index_info|foreign_key_list))\b/i;
  if (!allowed.test(stripped)) {
    throw new Error("query_db only runs SELECT, WITH, EXPLAIN or read-only PRAGMA statements");
  }
  assertSingleStatement(sql);
}

/** Throws with a reason when a write statement is not allowed. Returns the target table. */
export function checkWriteStatement(sql: string): { table: string; verb: string } {
  const single = assertSingleStatement(sql);
  const match =
    /^(INSERT(?:\s+OR\s+(?:REPLACE|IGNORE|ABORT|FAIL|ROLLBACK))?\s+INTO|UPDATE|DELETE\s+FROM)\s+[`"]?(\w+)[`"]?/i.exec(
      stripLiteralsAndComments(single).trim(),
    );
  if (!match) {
    throw new Error("write_db only runs INSERT, UPDATE or DELETE statements");
  }
  const verb = (match[1] ?? "").toUpperCase().startsWith("INSERT")
    ? "INSERT"
    : (match[1] ?? "").toUpperCase().startsWith("UPDATE")
      ? "UPDATE"
      : "DELETE";
  const table = (match[2] ?? "").toLowerCase();

  if (DENY_WRITE_TABLES.has(table) || /_tokens$/.test(table) || table.startsWith("stripe_")) {
    throw new Error(`writes to ${table} are not allowed from this tool`);
  }
  // audit_log is append-only (CLAUDE.md): inserting is fine, changing history is not.
  if (table === "audit_log" && verb !== "INSERT") {
    throw new Error("audit_log is append-only: only INSERT is allowed");
  }
  // Mass UPDATE / DELETE without a WHERE is how a dev DB gets wiped by accident.
  if (verb !== "INSERT" && !/\bWHERE\b/i.test(stripLiteralsAndComments(single))) {
    throw new Error(`${verb} on ${table} needs a WHERE clause`);
  }
  return { table, verb };
}

function assertDevDbExists(): void {
  if (!existsSync(DEV_DB_PATH)) {
    throw new Error(`dev database not found at ${DEV_DB_PATH}. Run the backend once to create it.`);
  }
}

/** Runs a read-only query. Results are capped so one query cannot flood the context. */
export function runQuery(sql: string): string {
  checkReadStatement(sql);
  assertDevDbExists();
  const db = new Database(DEV_DB_PATH, { readonly: true });
  try {
    const rows = db.prepare(assertSingleStatement(sql)).all() as Record<string, unknown>[];
    const shown = rows.slice(0, MAX_ROWS);
    let text = JSON.stringify(shown, null, 2);
    if (text.length > MAX_RESULT_CHARS) {
      text = `${text.slice(0, MAX_RESULT_CHARS)}\n...[truncated]`;
    }
    const note = rows.length > MAX_ROWS ? `\n(${rows.length} rows, first ${MAX_ROWS} shown)` : "";
    return `${rows.length} row(s)\n${text}${note}`;
  } finally {
    db.close();
  }
}

/**
 * Validates every statement first, then asks the operator, then runs the batch
 * atomically. Nothing is written unless every statement passes and the operator says yes.
 */
export async function runWrites(
  statements: string[],
  confirm: (summary: string) => Promise<boolean>,
): Promise<string> {
  if (statements.length === 0) throw new Error("no statements given");
  const checked = statements.map((sql) => ({
    sql: assertSingleStatement(sql),
    ...checkWriteStatement(sql),
  }));
  assertDevDbExists();

  const summary = checked.map((c, i) => `  ${i + 1}. ${c.sql.replace(/\s+/g, " ")}`).join("\n");
  const approved = await confirm(
    `Apply ${checked.length} statement(s) to the DEV database?\n${summary}`,
  );
  if (!approved) return "Not applied: the operator declined.";

  const db = new Database(DEV_DB_PATH);
  try {
    db.exec("PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
    let changes = 0;
    db.exec("BEGIN IMMEDIATE");
    try {
      for (const c of checked) changes += db.prepare(c.sql).run().changes;
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw new Error(`rolled back, nothing was written: ${(err as Error).message}`);
    }
    return `Applied ${checked.length} statement(s), ${changes} row(s) changed.`;
  } finally {
    db.close();
  }
}
