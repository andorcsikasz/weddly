import "../setup";

import { describe, expect, test } from "bun:test";
import { bootstrapCouple, req, wipeAll } from "../helpers";

// Ties between run-of-show beats: a point of one beat is kept equal to a point
// of another, so moving or lengthening one carries the others. Covers the
// propagation (chains included), the refusals that keep ties consistent, and
// the rollback that stops a tie from pushing a beat off the wedding day.

type Ev = {
  id: number;
  starts_at_minutes: number;
  duration_minutes: number | null;
  updated_at: number;
};

async function mk(
  token: string,
  label: string,
  starts: number,
  duration: number | null,
): Promise<Ev> {
  const r = await req<{ event: Ev }>(
    "POST",
    "/api/schedule",
    { label, starts_at_minutes: starts, duration_minutes: duration },
    { token },
  );
  expect(r.status).toBe(201);
  return r.data.event;
}

async function patch(token: string, ev: Ev, body: Record<string, unknown>) {
  return req<{ event: Ev; moved: Ev[] }>("PATCH", `/api/schedule/${ev.id}`, body, {
    token,
    headers: { "If-Match": String(ev.updated_at) },
  });
}

async function link(token: string, a: Ev, aPoint: "start" | "end", b: Ev, bPoint: "start" | "end") {
  return req<{ link: { id: number }; moved: Ev[] }>(
    "POST",
    "/api/schedule/links",
    { a_event_id: a.id, a_point: aPoint, b_event_id: b.id, b_point: bPoint },
    { token },
  );
}

async function current(token: string, id: number): Promise<Ev> {
  const r = await req<{ events: Ev[] }>("GET", "/api/schedule", undefined, { token });
  const found = r.data.events.find((e) => e.id === id);
  if (!found) throw new Error(`event ${id} missing`);
  return found;
}

const H = (h: number) => h * 60;

/** Error body carries the stable code under `detail`. */
function codeOf(data: unknown): string | undefined {
  return (data as { detail?: { code?: string } } | undefined)?.detail?.code;
}

describe("schedule ties", () => {
  test("moving the party moves the dinner tied to its end, and a longer party moves it too", async () => {
    wipeAll();
    const { token } = await bootstrapCouple();
    const party = await mk(token, "Party", H(15), H(8)); // 15:00–23:00
    const dinner = await mk(token, "Dinner", H(23), 90);
    const r = await link(token, party, "end", dinner, "start");
    expect(r.status).toBe(201);

    const moved = await patch(token, party, { starts_at_minutes: H(16) });
    expect(moved.status).toBe(200);
    expect(moved.data.moved.map((e) => e.id)).toEqual([dinner.id]);
    expect((await current(token, dinner.id)).starts_at_minutes).toBe(H(24));

    const party2 = await current(token, party.id);
    const longer = await patch(token, party2, { duration_minutes: H(6) });
    expect(longer.status).toBe(200);
    expect((await current(token, dinner.id)).starts_at_minutes).toBe(H(22));
  });

  test("a chain moves as one: moving the first beat carries every beat tied after it", async () => {
    wipeAll();
    const { token } = await bootstrapCouple();
    const a = await mk(token, "A", H(14), 60);
    const b = await mk(token, "B", H(15), 60);
    const c = await mk(token, "C", H(16), 60);
    expect((await link(token, a, "end", b, "start")).status).toBe(201);
    expect((await link(token, b, "end", c, "start")).status).toBe(201);

    const r = await patch(token, a, { starts_at_minutes: H(13) });
    expect(r.status).toBe(200);
    expect(r.data.moved.map((e) => e.id).sort()).toEqual([b.id, c.id].sort());
    expect((await current(token, b.id)).starts_at_minutes).toBe(H(14));
    expect((await current(token, c.id)).starts_at_minutes).toBe(H(15));
  });

  test("creating a tie moves the second beat to meet the first, and keeps the first in place", async () => {
    wipeAll();
    const { token } = await bootstrapCouple();
    const party = await mk(token, "Party", H(15), H(8));
    const dinner = await mk(token, "Dinner", H(20), 90);
    const r = await link(token, party, "end", dinner, "start");
    expect(r.status).toBe(201);
    expect(r.data.moved.map((e) => e.id)).toEqual([dinner.id]);
    expect((await current(token, dinner.id)).starts_at_minutes).toBe(H(23));
    expect((await current(token, party.id)).starts_at_minutes).toBe(H(15));
  });

  test("a beat is never tied twice, and a loop is refused", async () => {
    wipeAll();
    const { token } = await bootstrapCouple();
    const a = await mk(token, "A", H(10), 60);
    const b = await mk(token, "B", H(11), 60);
    const c = await mk(token, "C", H(12), 60);
    expect((await link(token, a, "end", b, "start")).status).toBe(201);
    expect((await link(token, b, "end", c, "start")).status).toBe(201);
    const again = await link(token, a, "start", b, "start");
    expect(again.status).toBe(400);
    expect(codeOf(again.data)).toBe("link_cycle");
    const loop = await link(token, c, "start", a, "start");
    expect(loop.status).toBe(400);
    expect(codeOf(loop.data)).toBe("link_cycle");
  });

  test("a beat cannot be tied to itself, and an end needs a duration", async () => {
    wipeAll();
    const { token } = await bootstrapCouple();
    const a = await mk(token, "A", H(10), 60);
    const open = await mk(token, "Open", H(12), null);
    const self = await link(token, a, "start", a, "end");
    expect(codeOf(self.data)).toBe("link_self");
    const noEnd = await link(token, open, "end", a, "start");
    expect(noEnd.status).toBe(400);
    expect(codeOf(noEnd.data)).toBe("link_needs_duration");
  });

  test("a bad point name is refused", async () => {
    wipeAll();
    const { token } = await bootstrapCouple();
    const a = await mk(token, "A", H(10), 60);
    const b = await mk(token, "B", H(11), 60);
    const r = await req(
      "POST",
      "/api/schedule/links",
      { a_event_id: a.id, a_point: "middle", b_event_id: b.id, b_point: "start" },
      { token },
    );
    expect(r.status).toBe(400);
    expect(codeOf(r.data)).toBe("link_bad_point");
  });

  test("a tie that would push a beat past the wedding day is refused, and nothing is kept", async () => {
    wipeAll();
    const { token } = await bootstrapCouple();
    const a = await mk(token, "A", 2800, 200); // ends at 3000, past the clock
    const b = await mk(token, "B", H(10), 60);
    const r = await link(token, a, "end", b, "start");
    expect(r.status).toBe(400);
    expect(codeOf(r.data)).toBe("link_out_of_range");
    expect((await current(token, b.id)).starts_at_minutes).toBe(H(10));
    const links = await req<{ links: unknown[] }>("GET", "/api/schedule", undefined, { token });
    expect(links.data.links).toEqual([]);
  });

  test("a move whose tied beat would leave the day is rejected whole", async () => {
    wipeAll();
    const { token } = await bootstrapCouple();
    const a = await mk(token, "A", H(20), 60);
    const b = await mk(token, "B", 2870, 5);
    expect((await link(token, a, "end", b, "start")).status).toBe(201);
    // a ends at 21:00 and pins b to it; moving a to 47:50 would drag b to 48:50.
    const late = await patch(token, a, { starts_at_minutes: 2850 });
    expect(late.status).toBe(400);
    expect(codeOf(late.data)).toBe("link_out_of_range");
    expect((await current(token, a.id)).starts_at_minutes).toBe(H(20));
  });

  test("removing a tie moves nothing", async () => {
    wipeAll();
    const { token } = await bootstrapCouple();
    const party = await mk(token, "Party", H(15), H(8));
    const dinner = await mk(token, "Dinner", H(23), 90);
    const created = await link(token, party, "end", dinner, "start");
    const del = await req("DELETE", `/api/schedule/links/${created.data.link.id}`, undefined, {
      token,
    });
    expect(del.status).toBe(200);
    const before = (await current(token, dinner.id)).starts_at_minutes;
    await patch(token, await current(token, party.id), { starts_at_minutes: H(16) });
    expect((await current(token, dinner.id)).starts_at_minutes).toBe(before);
  });

  test("deleting a beat drops its ties", async () => {
    wipeAll();
    const { token } = await bootstrapCouple();
    const a = await mk(token, "A", H(10), 60);
    const b = await mk(token, "B", H(11), 60);
    expect((await link(token, a, "end", b, "start")).status).toBe(201);
    expect((await req("DELETE", `/api/schedule/${a.id}`, undefined, { token })).status).toBe(200);
    const list = await req<{ links: unknown[] }>("GET", "/api/schedule", undefined, { token });
    expect(list.data.links).toEqual([]);
  });

  test("another couple's beat cannot be tied", async () => {
    wipeAll();
    const mine = await bootstrapCouple("mine-link@weddly.test");
    const theirs = await bootstrapCouple("theirs-link@weddly.test");
    const mineEv = await mk(mine.token, "Mine", H(10), 60);
    const theirEv = await mk(theirs.token, "Theirs", H(11), 60);
    const r = await link(mine.token, mineEv, "end", theirEv, "start");
    expect(r.status).toBe(400);
    expect(codeOf(r.data)).toBe("link_event_not_found");
  });
});
