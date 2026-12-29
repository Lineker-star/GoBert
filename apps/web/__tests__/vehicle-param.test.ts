import { describe, expect, it } from "vitest";
import { canonicalPlannerQuery, plannerHref, serviceFromQuery, serviceHref, vehicleFromQuery } from "@/lib/vehicle-param";
import { ALL_SERVICES } from "@/lib/domain";

const q = (s: string) => new URLSearchParams(s);

describe("vehicle / service link parameters (L12)", () => {
  it("planner accepts ?vehicle= and ?service= alike", () => {
    expect(vehicleFromQuery(q("vehicle=moto"))).toBe("moto");
    expect(vehicleFromQuery(q("service=moto"))).toBe("moto");
    expect(vehicleFromQuery(q("service=ride"))).toBe("taxi");
    expect(vehicleFromQuery(q("service=cargo"))).toBe("truck");
    expect(vehicleFromQuery(q("service=taxi"))).toBe("taxi");
    expect(vehicleFromQuery(q("vehicle=TRICYCLE"))).toBe("tricycle");
  });

  it("?vehicle= wins over ?service=, and junk is ignored", () => {
    expect(vehicleFromQuery(q("vehicle=truck&service=moto"))).toBe("truck");
    expect(vehicleFromQuery(q("vehicle=plane&service=ride"))).toBe("taxi");
    expect(vehicleFromQuery(q("service=travel"))).toBeNull();
    expect(vehicleFromQuery(q(""))).toBeNull();
    expect(vehicleFromQuery(q("vehicle=car_rental"))).toBeNull();
  });

  it("directory accepts ?service= and ?vehicle= alike", () => {
    expect(serviceFromQuery(q("service=logistics"))).toBe("logistics");
    expect(serviceFromQuery(q("vehicle=moto"))).toBe("moto");
    expect(serviceFromQuery(q("vehicle=taxi"))).toBe("ride");
    expect(serviceFromQuery(q("vehicle=truck"))).toBe("cargo");
    expect(serviceFromQuery(q("service=nope"))).toBeNull();
  });

  it("canonical planner query keeps one vehicle= and the other parameters", () => {
    expect(canonicalPlannerQuery(q("service=ride&lat=4.5&lng=13.6")).toString()).toBe("lat=4.5&lng=13.6&vehicle=taxi");
    expect(canonicalPlannerQuery(q("vehicle=moto&service=moto")).toString()).toBe("vehicle=moto");
    expect(canonicalPlannerQuery(q("service=travel&rider=abc")).toString()).toBe("rider=abc");
  });

  it("every service tile leads to a page with one canonical parameter", () => {
    expect(plannerHref("moto")).toBe("?vehicle=moto");
    for (const s of ALL_SERVICES) {
      const href = serviceHref(s);
      expect(href).not.toMatch(/\/map/);
      expect(href.includes("vehicle=") && href.includes("service=")).toBe(false);
      if (href.includes("vehicle=")) expect(vehicleFromQuery(q(href.split("?")[1]))).not.toBeNull();
      if (href.includes("service=")) expect(serviceFromQuery(q(href.split("?")[1]))).toBe(s);
    }
    expect(serviceHref("ride")).toBe("?vehicle=taxi");
    expect(serviceHref("rent")).toBe("/rent");
    expect(serviceHref("travel")).toBe("/directory?service=travel");
  });
});
