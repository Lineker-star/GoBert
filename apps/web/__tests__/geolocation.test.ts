import { describe, expect, it } from "vitest";
import { afterGiveUp, LOCATING_GIVE_UP_MS } from "@/hooks/useGeolocation";

describe("location give-up (L9)", () => {
  it("never spins longer than 8 seconds", () => {
    expect(LOCATING_GIVE_UP_MS).toBeLessThanOrEqual(8_000);
  });
  it("turns a still-locating state into unavailable", () => {
    expect(afterGiveUp({ position: null, status: "locating" })).toEqual({ position: null, status: "unavailable" });
  });
  it("keeps a found position and other statuses", () => {
    const fix = { lat: 4.57, lng: 13.68, accuracy: 20, heading: null, speed: null, at: 1 };
    expect(afterGiveUp({ position: fix, status: "watching" }).status).toBe("watching");
    expect(afterGiveUp({ position: null, status: "denied" }).status).toBe("denied");
    expect(afterGiveUp({ position: null, status: "idle" }).status).toBe("idle");
  });
});
