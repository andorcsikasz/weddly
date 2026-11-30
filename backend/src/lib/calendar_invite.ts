// RFC 5545 calendar invite (.ics) for a wedding day, attached to the guest's
// RSVP confirmation so "add to calendar" is one tap in any mail client.
//
// All-day on purpose: the couple stores a date, never a ceremony time, and
// inventing a time would put a wrong hour in a guest's diary. DTEND is the
// day AFTER (RFC 5545 DATE ends are exclusive).
//
// METHOD:PUBLISH, not REQUEST: there is no organiser to reply to, and a
// REQUEST makes some clients offer Accept/Decline buttons that would talk to
// an address nobody reads. The RSVP page is the place to change an answer.

import type { EmailAttachment } from "./mailer";

export interface AllDayInviteInput {
  /** Stable per couple (and per event), so a re-sent invite updates the same
   *  calendar entry rather than adding a second one. */
  uid: string;
  /** `YYYY-MM-DD`. Anything else throws, since a malformed date would produce an
   *  event the client silently drops. */
  date: string;
  summary: string;
  location?: string | null;
  description?: string | null;
  url?: string | null;
  /** Injected for tests; defaults to now. */
  stamp?: Date;
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** `YYYY-MM-DD` → `YYYYMMDD` for a DATE value, validating it is a real day. */
function compactDate(iso: string): { compact: string; next: string } {
  const m = DATE_RE.exec(iso);
  if (!m) throw new Error(`calendar invite: bad date ${JSON.stringify(iso)}`);
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const start = new Date(Date.UTC(y, mo - 1, d));
  if (start.getUTCFullYear() !== y || start.getUTCMonth() !== mo - 1 || start.getUTCDate() !== d) {
    throw new Error(`calendar invite: impossible date ${iso}`);
  }
  const end = new Date(start.getTime() + 86_400_000);
  const pad = (n: number) => String(n).padStart(2, "0");
  const fmt = (x: Date) => `${x.getUTCFullYear()}${pad(x.getUTCMonth() + 1)}${pad(x.getUTCDate())}`;
  return { compact: fmt(start), next: fmt(end) };
}

function stampUtc(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}` +
    `T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`
  );
}

/** RFC 5545 §3.3.11 TEXT escaping. Order matters: backslash first. */
export function escapeIcsText(raw: string): string {
  return raw
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r\n|\r|\n/g, "\\n");
}

/** RFC 5545 §3.1: content lines are at most 75 OCTETS, continuation lines
 *  start with one space. Folding by characters would split a multi-byte
 *  character (ő, é) and corrupt it, so the split is by UTF-8 byte count. */
export function foldIcsLine(line: string): string {
  const enc = new TextEncoder();
  const out: string[] = [];
  let current = "";
  let bytes = 0;
  let limit = 75;
  for (const ch of line) {
    const size = enc.encode(ch).length;
    if (bytes + size > limit) {
      out.push(current);
      current = "";
      bytes = 0;
      limit = 74; // the continuation's leading space uses one of the 75
    }
    current += ch;
    bytes += size;
  }
  out.push(current);
  return out.map((part, i) => (i === 0 ? part : ` ${part}`)).join("\r\n");
}

/** The .ics document itself, CRLF-terminated as the spec requires. */
export function buildAllDayInvite(input: AllDayInviteInput): string {
  const { compact, next } = compactDate(input.date);
  const lines: string[] = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Weddly//Wedding invite//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${input.uid}`,
    `DTSTAMP:${stampUtc(input.stamp ?? new Date())}`,
    `DTSTART;VALUE=DATE:${compact}`,
    `DTEND;VALUE=DATE:${next}`,
    `SUMMARY:${escapeIcsText(input.summary)}`,
    "STATUS:CONFIRMED",
    "TRANSP:OPAQUE",
    "SEQUENCE:0",
  ];
  if (input.location) lines.push(`LOCATION:${escapeIcsText(input.location)}`);
  if (input.description) lines.push(`DESCRIPTION:${escapeIcsText(input.description)}`);
  if (input.url) lines.push(`URL:${input.url}`);
  lines.push("END:VEVENT", "END:VCALENDAR");
  return `${lines.map(foldIcsLine).join("\r\n")}\r\n`;
}

/** Wrap a built invite as a mail attachment. Base64 because the Resend API
 *  takes attachment bodies as base64 strings. */
export function calendarInviteAttachment(input: AllDayInviteInput): EmailAttachment {
  const text = buildAllDayInvite(input);
  return {
    filename: "wedding.ics",
    contentType: "text/calendar; method=PUBLISH; charset=utf-8",
    contentBase64: Buffer.from(text, "utf8").toString("base64"),
  };
}
