// The guest's "yes" RSVP confirmation carries a wedding-day calendar invite
// (.ics). Pure-function coverage: the ICS document, its folding and escaping,
// the Resend wire payload, and which RSVP answers get an attachment at all.

import "../setup";

import { describe, expect, test } from "bun:test";
import { buildAllDayInvite, escapeIcsText, foldIcsLine } from "../../src/lib/calendar_invite";
import { buildResendPayload } from "../../src/lib/mailer";
import { buildEmail } from "../../src/domain/emails/templates";
import { guestTimeline } from "@shared/schedule";
import type { RsvpThanksForGuestPayload } from "../../src/domain/emails/templates";

const BASE_INVITE = {
  uid: "wedding-7@tryweddly.com",
  date: "2027-06-12",
  summary: "Mia & Lucas's wedding",
  stamp: new Date(Date.UTC(2026, 10, 30, 9, 5, 7)),
};

function unfold(ics: string): string[] {
  return ics
    .replace(/\r\n[ \t]/g, "")
    .split("\r\n")
    .filter((l) => l.length > 0);
}

describe("buildAllDayInvite", () => {
  test("is a CRLF-terminated VCALENDAR with one all-day VEVENT", () => {
    const ics = buildAllDayInvite({ ...BASE_INVITE, location: "Castle, Eger" });
    expect(ics.endsWith("\r\n")).toBe(true);
    const lines = unfold(ics);
    expect(lines[0]).toBe("BEGIN:VCALENDAR");
    expect(lines).toContain("METHOD:PUBLISH");
    expect(lines).toContain("BEGIN:VEVENT");
    expect(lines).toContain("UID:wedding-7@tryweddly.com");
    expect(lines).toContain("DTSTAMP:20261130T090507Z");
    expect(lines).toContain("DTSTART;VALUE=DATE:20270612");
    // DATE end is exclusive: the event ends the morning of the next day.
    expect(lines).toContain("DTEND;VALUE=DATE:20270613");
    expect(lines).toContain("LOCATION:Castle\\, Eger");
    expect(lines[lines.length - 1]).toBe("END:VCALENDAR");
  });

  test("omits LOCATION and DESCRIPTION when there is nothing to say", () => {
    const lines = unfold(buildAllDayInvite({ ...BASE_INVITE, location: null }));
    expect(lines.some((l) => l.startsWith("LOCATION:"))).toBe(false);
    expect(lines.some((l) => l.startsWith("DESCRIPTION:"))).toBe(false);
  });

  test("rolls over a month and leap day when computing the exclusive end", () => {
    const lines = unfold(buildAllDayInvite({ ...BASE_INVITE, date: "2028-02-28" }));
    expect(lines).toContain("DTEND;VALUE=DATE:20280229");
    const lastDay = unfold(buildAllDayInvite({ ...BASE_INVITE, date: "2028-02-29" }));
    expect(lastDay).toContain("DTEND;VALUE=DATE:20280301");
  });

  test("refuses a date that is not a real day instead of writing an event no client shows", () => {
    expect(() => buildAllDayInvite({ ...BASE_INVITE, date: "2027-02-30" })).toThrow();
    expect(() => buildAllDayInvite({ ...BASE_INVITE, date: "12/06/2027" })).toThrow();
  });
});

describe("escapeIcsText / foldIcsLine", () => {
  test("escapes separators and newlines per RFC 5545, backslash first", () => {
    expect(escapeIcsText("a;b,c\\d\ne")).toBe("a\\;b\\,c\\\\d\\ne");
  });

  test("folds long lines at 75 octets without splitting a multi-byte character", () => {
    const folded = foldIcsLine(`SUMMARY:${"ő".repeat(60)}`);
    for (const physical of folded.split("\r\n")) {
      expect(new TextEncoder().encode(physical).length).toBeLessThanOrEqual(75);
    }
    // Round-trips exactly: unfolding gives back the original characters.
    expect(folded.replace(/\r\n /g, "")).toBe(`SUMMARY:${"ő".repeat(60)}`);
  });
});

describe("buildResendPayload attachments", () => {
  test("no attachments key at all when there is nothing to attach", () => {
    const payload = buildResendPayload({
      to: "a@b.test",
      subject: "s",
      html: "<p>x</p>",
      text: "x",
    });
    expect("attachments" in payload).toBe(false);
  });

  test("passes the .ics through with its content type, base64 body", () => {
    const payload = buildResendPayload({
      to: "a@b.test",
      subject: "s",
      html: "<p>x</p>",
      text: "x",
      attachments: [
        {
          filename: "wedding.ics",
          contentType: "text/calendar; method=PUBLISH; charset=utf-8",
          contentBase64: "QkVHSU4=",
        },
      ],
    });
    expect(payload.attachments).toEqual([
      {
        filename: "wedding.ics",
        content: "QkVHSU4=",
        content_type: "text/calendar; method=PUBLISH; charset=utf-8",
      },
    ]);
  });
});

describe("rsvp_thanks_for_guest calendar invite", () => {
  const base: RsvpThanksForGuestPayload = {
    coupleDisplayName: "Mia & Lucas",
    weddingDate: "2027-06-12",
    rsvpStatus: "yes",
    rsvpPageUrl: "https://tryweddly.test/rsvp/abc",
    location: "Vár Hotel, Eger",
    calendarUid: "wedding-7@tryweddly.com",
  };
  const ctx = { recipientName: "Anna", recipientLocale: "en" as const };

  test("a yes carries wedding.ics with the venue as its location", () => {
    const built = buildEmail("rsvp_thanks_for_guest", base, ctx);
    expect(built.attachments).toHaveLength(1);
    const att = built.attachments![0]!;
    expect(att.filename).toBe("wedding.ics");
    expect(att.contentType).toContain("text/calendar");
    const ics = Buffer.from(att.contentBase64, "base64").toString("utf8");
    expect(ics).toContain("DTSTART;VALUE=DATE:20270612");
    expect(ics).toContain("LOCATION:Vár Hotel\\, Eger");
    expect(ics).toContain("UID:wedding-7@tryweddly.com");
  });

  test("a no and a maybe get no calendar entry", () => {
    for (const rsvpStatus of ["no", "maybe"] as const) {
      const built = buildEmail("rsvp_thanks_for_guest", { ...base, rsvpStatus }, ctx);
      expect(built.attachments).toBeUndefined();
    }
  });

  test("no date or no UID means no attachment rather than a broken event", () => {
    expect(
      buildEmail("rsvp_thanks_for_guest", { ...base, weddingDate: null }, ctx).attachments,
    ).toBeUndefined();
    expect(
      buildEmail("rsvp_thanks_for_guest", { ...base, calendarUid: null }, ctx).attachments,
    ).toBeUndefined();
  });

  test("a yes with no venue still gets the date", () => {
    const built = buildEmail("rsvp_thanks_for_guest", { ...base, location: null }, ctx);
    const ics = Buffer.from(built.attachments![0]!.contentBase64, "base64").toString("utf8");
    expect(ics).toContain("DTSTART;VALUE=DATE:20270612");
    expect(ics).not.toContain("LOCATION:");
  });
});

describe("calendar entry links the guest website", () => {
  const base: RsvpThanksForGuestPayload = {
    coupleDisplayName: "Mia & Lucas",
    weddingDate: "2027-06-12",
    rsvpStatus: "yes",
    rsvpPageUrl: "https://tryweddly.test/rsvp/abc",
    calendarUid: "wedding-7@tryweddly.com",
  };
  const ctx = { recipientName: "Anna", recipientLocale: "en" as const };
  const icsOf = (p: RsvpThanksForGuestPayload) =>
    Buffer.from(
      buildEmail("rsvp_thanks_for_guest", p, ctx).attachments![0]!.contentBase64,
      "base64",
    ).toString("utf8");

  test("URL is the guest site when it is published", () => {
    const ics = icsOf({ ...base, websiteUrl: "https://tryweddly.test/w/mia-lucas" });
    expect(ics).toContain("URL:https://tryweddly.test/w/mia-lucas");
  });

  test("falls back to the RSVP page while the site is unpublished", () => {
    const ics = icsOf({ ...base, websiteUrl: null });
    expect(ics).toContain("URL:https://tryweddly.test/rsvp/abc");
  });
});

describe("guestTimeline", () => {
  const beat = (label: string, t: number, key = false) => ({
    label,
    starts_at_minutes: t,
    is_key_moment: key,
  });

  test("drops technical beats, which are never guest-facing", () => {
    const out = guestTimeline([
      beat("Sound check", 600),
      beat("Vendégek érkezése", 900),
      beat("Szertartás", 1000),
    ]).map((e) => e.label);
    expect(out).toEqual(["Vendégek érkezése", "Szertartás"]);
  });

  test("drops everything from the first closing beat onwards", () => {
    const out = guestTimeline([
      beat("Ceremony", 1000),
      beat("First dance", 1200),
      beat("Vendor load-out", 1380),
      beat("After-party", 1400),
    ]).map((e) => e.label);
    expect(out).toEqual(["Ceremony", "First dance"]);
  });

  test("a couple's flagged key moment stays even when it looks technical", () => {
    const out = guestTimeline([beat("Sound check", 600, true), beat("Ceremony", 1000)]).map(
      (e) => e.label,
    );
    expect(out).toEqual(["Sound check", "Ceremony"]);
  });

  test("a label matching neither list is kept, since hiding a real moment is worse", () => {
    const out = guestTimeline([beat("Bride gets ready", 800), beat("Dinner", 1200)]).map(
      (e) => e.label,
    );
    expect(out).toEqual(["Bride gets ready", "Dinner"]);
  });
});
