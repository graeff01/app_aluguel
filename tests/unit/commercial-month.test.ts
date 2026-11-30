import { describe, expect, it } from "vitest";
import { commercialRangeOf, wholeMonthOf } from "@/server/commercial-month";

describe("mês comercial", () => {
  it("vai do dia seguinte ao fechamento anterior até o fechamento do mês; sem data, o mês do calendário", () => {
    const closes = new Map([["2026-09", "2026-10-05"], ["2026-10", "2026-11-05"]]);
    expect(commercialRangeOf("2026-10", closes)).toEqual({ from: "2026-10-06", to: "2026-11-05", closed: true, closesOn: "2026-11-05" });
    expect(commercialRangeOf("2026-11", closes)).toEqual({ from: "2026-11-06", to: "2026-11-30", closed: false, closesOn: null });
    expect(commercialRangeOf("2026-08", closes)).toEqual({ from: "2026-08-01", to: "2026-08-31", closed: false, closesOn: null });
    expect(commercialRangeOf("2027-01", new Map([["2026-12", "2027-01-06"]]))).toMatchObject({ from: "2027-01-07", to: "2027-01-31" });
  });
  it("só um mês inteiro do calendário vira mês comercial", () => {
    expect(wholeMonthOf("2026-10-01", "2026-10-31")).toBe("2026-10");
    expect(wholeMonthOf("2026-11-01", "2026-11-30")).toBe("2026-11");
    expect(wholeMonthOf("2026-10-02", "2026-10-31")).toBeNull();
    expect(wholeMonthOf("2026-10-01", "2026-11-05")).toBeNull();
  });
});
