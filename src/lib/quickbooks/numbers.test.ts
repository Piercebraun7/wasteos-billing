import { describe, expect, it } from "vitest";
import { firstFreeNumber, highestNumber, numbersUsed } from "./numbers";

describe("invoice numbers shared with QuickBooks", () => {
  it("keeps the next number when QuickBooks has not used it", () => {
    expect(firstFreeNumber(1225, numbersUsed([{ DocNumber: "1224" }]))).toBe(1225);
  });
  it("skips past numbers QuickBooks has already used", () => {
    expect(firstFreeNumber(1225, numbersUsed([{ DocNumber: "1225" }, { DocNumber: "1226" }, { DocNumber: "1228" }]))).toBe(1227);
  });
  it("ignores QuickBooks numbers that are not plain numbers", () => {
    expect(firstFreeNumber(1225, numbersUsed([{ DocNumber: "INV-1225" }, { DocNumber: null }, {}]))).toBe(1225);
  });
  it("finds the highest QuickBooks number by value, not by how it sorts as text", () => {
    expect(highestNumber([{ DocNumber: "999" }, { DocNumber: "1224" }, { DocNumber: "1037" }, { DocNumber: "INV-9000" }])).toBe(1224);
    expect(highestNumber([])).toBe(0);
  });
});
