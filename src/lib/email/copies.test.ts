import { describe, expect, it } from "vitest";
import { copiesFor, describeRule, parseAddresses, readRules, ruleFor } from "./copies";

const stored = { profiles: [
  { id: "x1", name: "Ops team", cc: ["ops@kaizen.test"], bcc: [] },
  { id: "default", name: "Default", cc: [], bcc: ["Owner@kaizen.test", "jr@kaizen.test"] },
] };

describe("named rules for who is copied", () => {
  it("lists Default first, and uses it when nothing is picked", () => {
    expect(readRules(stored).map((r) => r.name)).toEqual(["Default", "Ops team"]);
    expect(copiesFor(stored, undefined, ["pm@prop.test"], ["cc@prop.test"])).toMatchObject({ cc: ["cc@prop.test"], bcc: ["owner@kaizen.test", "jr@kaizen.test"] });
    expect(ruleFor(stored, "gone").id).toBe("default");
  });
  it("uses the rule picked", () => {
    expect(copiesFor(stored, "x1", ["pm@prop.test"], [])).toMatchObject({ cc: ["ops@kaizen.test"], bcc: [] });
  });
  it("never lists the same person twice", () => {
    expect(copiesFor(stored, "default", ["jr@kaizen.test"], ["owner@kaizen.test"])).toMatchObject({ cc: ["owner@kaizen.test"], bcc: [] });
  });
  it("always has a Default, even with nothing stored, and carries over the earlier layout", () => {
    expect(readRules(null)).toEqual([{ id: "default", name: "Default", cc: [], bcc: [] }]);
    expect(readRules({ all: { cc: [], bcc: ["a@b.co"] } })[0].bcc).toEqual(["a@b.co"]);
  });
  it("describes a rule and splits typed addresses", () => {
    expect(describeRule(readRules(stored)[0])).toBe("Default: BCC owner@kaizen.test, jr@kaizen.test");
    expect(parseAddresses("a@b.co, C@D.co;  nope  a@b.co")).toEqual({ good: ["a@b.co", "c@d.co"], bad: ["nope"] });
  });
});
