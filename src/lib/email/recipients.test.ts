import { expect, it } from "vitest";
import { chosenRecipients, standardRecipients } from "./recipients";

const contacts = [
  { email: "AP@Example.com", is_active: true, delivery: "to" },
  { email: "manager@example.com", is_active: true, delivery: "cc" },
  { email: "gone@example.com", is_active: false, delivery: "to" },
];
const form = (fields: Record<string, string>) => { const fd = new FormData(); for (const [k, v] of Object.entries(fields)) fd.set(k, v); return fd; };

it("uses the property's active contacts when the page did not edit the lines", () => {
  expect(standardRecipients(contacts)).toEqual({ to: ["ap@example.com"], cc: ["manager@example.com"] });
  expect(chosenRecipients(form({}), contacts)).toEqual({ to: ["ap@example.com"], cc: ["manager@example.com"] });
});

it("uses the edited lines exactly, for this email only", () => {
  expect(chosenRecipients(form({ to_list: "owner@example.com, ap@example.com", cc_list: "ap@example.com, regional@example.com" }), contacts))
    .toEqual({ to: ["owner@example.com", "ap@example.com"], cc: ["regional@example.com"] });
});

it("refuses an empty To line or a typo, so nothing is sent", () => {
  expect(chosenRecipients(form({ to_list: "", cc_list: "a@b.co" }), contacts)).toEqual({ error: expect.stringContaining("no one in the To line") });
  expect(chosenRecipients(form({ to_list: "owner@example", cc_list: "" }), contacts)).toEqual({ error: expect.stringContaining("owner@example") });
});
