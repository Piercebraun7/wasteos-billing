import { describe, expect, it } from "vitest";
import { copiesFor, parseAddresses, readRules } from "./copies";

const rules = { all: { cc: [], bcc: ["Owner@kaizen.test", "jr@kaizen.test"] }, reminder: { cc: ["ar@kaizen.test"], bcc: ["jr@kaizen.test"] } };

describe("who is copied on a customer email", () => {
  it("adds the standing BCC to every kind, and the kind's own rule on top", () => {
    expect(copiesFor(rules, "invoice", ["pm@prop.test"], ["cc@prop.test"])).toEqual({ cc: ["cc@prop.test"], bcc: ["owner@kaizen.test", "jr@kaizen.test"] });
    expect(copiesFor(rules, "reminder", ["pm@prop.test"], [])).toEqual({ cc: ["ar@kaizen.test"], bcc: ["owner@kaizen.test", "jr@kaizen.test"] });
  });
  it("never lists the same person twice", () => {
    const out = copiesFor(rules, "invoice", ["jr@kaizen.test"], ["owner@kaizen.test"]);
    expect(out).toEqual({ cc: ["owner@kaizen.test"], bcc: [] });
  });
  it("copes with nothing stored, and with junk", () => {
    expect(copiesFor(null, "notice", ["a@b.co"], [])).toEqual({ cc: [], bcc: [] });
    expect(readRules({ all: { bcc: ["not an email", "x@y.co"] } }).all.bcc).toEqual(["x@y.co"]);
  });
  it("splits typed addresses and names the bad ones", () => {
    expect(parseAddresses("a@b.co, C@D.co;  nope  a@b.co")).toEqual({ good: ["a@b.co", "c@d.co"], bad: ["nope"] });
  });
});
