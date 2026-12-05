// The "come back to this vendor after you sign up" memory. The rule that
// matters is what it refuses: the destination is an allowlist of ONE shape (an
// in-app vendor page), so a poisoned value in storage can never become an open
// redirect, and it is handed back exactly once.

import { beforeEach, describe, expect, it } from "bun:test";
import {
  isSafeDestination,
  rememberDestination,
  takeDestination,
  takeInviteDestination,
} from "@/lib/post_signup_destination";

const KEY = "weddly.post_signup_destination";
const DAY = 24 * 60 * 60 * 1000;

beforeEach(() => {
  try {
    localStorage.clear();
  } catch {
    /* happy-dom without storage, ignore */
  }
});

describe("isSafeDestination", () => {
  it("accepts an in-app vendor page, bare or pretty", () => {
    expect(isSafeDestination("/app/suppliers/v12")).toBe(true);
    expect(isSafeDestination("/app/suppliers/magyar-foto-v12")).toBe(true);
    expect(isSafeDestination("/app/suppliers/oreg-tolgy-kastely-fogado-c17")).toBe(true);
  });

  it("refuses everything that is not exactly that", () => {
    for (const bad of [
      "https://evil.example/app/suppliers/v12",
      "//evil.example",
      "/app",
      "/app/suppliers",
      "/app/suppliers/",
      "/app/suppliers/v12/../../admin",
      "/app/suppliers/..",
      "/app/suppliers/.",
      "/app/suppliers/v12?next=//evil.example",
      "/app/admin/users",
      "javascript:alert(1)",
      "/app/suppliers/" + "a".repeat(121),
      "",
      null,
      42,
    ]) {
      expect(isSafeDestination(bad)).toBe(false);
    }
  });
});

describe("isSafeDestination: camera start", () => {
  it("accepts the tier and a tryout code, alone or together", () => {
    expect(isSafeDestination("/camera/start")).toBe(true);
    expect(isSafeDestination("/camera/start?cap=100")).toBe(true);
    expect(isSafeDestination("/camera/start?code=CAM-7K2Q9XHM")).toBe(true);
    expect(isSafeDestination("/camera/start?cap=50&code=FAIR2027")).toBe(true);
  });

  it("refuses a code in any other shape", () => {
    for (const bad of [
      "/camera/start?code=",
      "/camera/start?code=ab",
      "/camera/start?code=CAM-1//evil.example",
      "/camera/start?code=CAM-1&next=https://evil.example",
      "/camera/start?code=fair2027",
    ]) {
      expect(isSafeDestination(bad)).toBe(false);
    }
  });
});

describe("remember + take", () => {
  it("hands the destination back exactly once", () => {
    rememberDestination("/app/suppliers/magyar-foto-v12");
    expect(takeDestination()).toBe("/app/suppliers/magyar-foto-v12");
    expect(takeDestination()).toBeNull();
  });

  it("never stores something unsafe in the first place", () => {
    rememberDestination("https://evil.example");
    expect(localStorage.getItem(KEY)).toBeNull();
    expect(takeDestination()).toBeNull();
  });

  it("forgets a destination after a week", () => {
    const start = 1_800_000_000_000;
    rememberDestination("/app/suppliers/v12", start);
    expect(takeDestination(start + 8 * DAY)).toBeNull();

    rememberDestination("/app/suppliers/v12", start);
    expect(takeDestination(start + 6 * DAY)).toBe("/app/suppliers/v12");
  });

  it("ignores, and clears, a value it would never have written", () => {
    localStorage.setItem(KEY, JSON.stringify({ path: "https://evil.example", at: Date.now() }));
    expect(takeDestination()).toBeNull();
    expect(localStorage.getItem(KEY)).toBeNull();

    localStorage.setItem(KEY, "not json at all");
    expect(takeDestination()).toBeNull();

    localStorage.setItem(KEY, JSON.stringify({ path: "/app/suppliers/v12" }));
    expect(takeDestination()).toBeNull();
  });
});

describe("isSafeDestination: partner invite", () => {
  const TOKEN = "a369332d4028b3a058b47c8f8f49a557c618f85867118b79";

  it("accepts an invite link with its token", () => {
    expect(isSafeDestination(`/invite/${TOKEN}`)).toBe(true);
  });

  it("refuses anything that is not a bare invite token", () => {
    for (const bad of [
      "/invite/",
      "/invite/short",
      `/invite/${TOKEN}/accept`,
      `//invite/${TOKEN}`,
      `https://evil.example/invite/${TOKEN}`,
      `/invite/${TOKEN}?next=https://evil.example`,
    ]) {
      expect(isSafeDestination(bad)).toBe(false);
    }
  });
});

describe("takeInviteDestination", () => {
  const TOKEN = "a369332d4028b3a058b47c8f8f49a557c618f85867118b79";

  it("returns the remembered invite once, then nothing", () => {
    rememberDestination(`/invite/${TOKEN}`);
    expect(takeInviteDestination()).toBe(`/invite/${TOKEN}`);
    expect(takeInviteDestination()).toBeNull();
  });

  it("leaves a remembered vendor page in place for its own hand-off", () => {
    rememberDestination("/app/suppliers/v12");
    expect(takeInviteDestination()).toBeNull();
    expect(takeDestination()).toBe("/app/suppliers/v12");
  });

  it("drops an invite that has aged past the window", () => {
    const start = 1_000_000;
    rememberDestination(`/invite/${TOKEN}`, start);
    expect(takeInviteDestination(start + 8 * DAY)).toBeNull();
  });
});
