import { describe, expect, it } from "vitest";
import { isVoided, latestPayment, paidInQuickBooks, syncNote, type SyncResult } from "./payments";

const none: SyncResult = { checked: 12, brought: 0, payments: 0, paidCents: 0, removed: 0, removedCents: 0, changed: [], voided: [], differences: [], problems: [] };

describe("reading payments from QuickBooks", () => {
  it("works out what is paid from the total and what is still open", () => {
    expect(paidInQuickBooks({ TotalAmt: 2409.72, Balance: 72.22 })).toBe(233750);
    expect(paidInQuickBooks({ TotalAmt: 800, Balance: 800 })).toBe(0);
    expect(paidInQuickBooks({ TotalAmt: 800, Balance: 0 })).toBe(80000);
  });
  it("uses the most recent linked payment for the date and check number", () => {
    const payments = new Map([["a", { Id: "a", TxnDate: "2026-11-02", PaymentRefNum: "100" }], ["b", { Id: "b", TxnDate: "2026-12-04", PaymentRefNum: "205" }]]);
    const inv = { Id: "1", TxnDate: "2026-11-01", CustomerRef: { value: "1" }, TotalAmt: 10, Balance: 0, LinkedTxn: [{ TxnId: "a", TxnType: "Payment" }, { TxnId: "b", TxnType: "Payment" }, { TxnId: "c", TxnType: "CreditMemo" }] };
    expect(latestPayment(inv, payments)).toMatchObject({ Id: "b", PaymentRefNum: "205" });
    expect(latestPayment({ ...inv, LinkedTxn: undefined }, payments)).toBeNull();
  });
  it("tells a voided invoice from one that is simply paid", () => {
    expect(isVoided({ TotalAmt: 0, Balance: 0, PrivateNote: "Voided" })).toBe(true);
    expect(isVoided({ TotalAmt: 800, Balance: 0 })).toBe(false);
    expect(isVoided({ TotalAmt: 0, Balance: 0 })).toBe(false);
  });
});

describe("what the audit reports", () => {
  it("says so plainly when everything matches", () => {
    expect(syncNote(none)).toBe("Checked 12 invoices against QuickBooks. Everything matches.");
  });
  it("lists each kind of finding on its own line", () => {
    const note = syncNote({ ...none, payments: 2, paidCents: 426250, removed: 1, removedCents: 35000, changed: ["1203 (amount)"], voided: ["1037"], brought: 1, differences: ["Village at Liberty Farms: QuickBooks shows $1,012.50 owed, this app shows $2,762.50."] });
    expect(note.split("\n")).toEqual([
      "Checked 12 invoices against QuickBooks.",
      "2 payments recorded, $4,262.50 in total.",
      "1 payment taken back off, $350.00 in total, because QuickBooks no longer shows it on the invoice.",
      "Updated to match QuickBooks: invoice 1203 (amount).",
      "Voided here because voided or deleted in QuickBooks: invoice 1037.",
      "1 new QuickBooks invoice brought in.",
      "Needs a look: Village at Liberty Farms: QuickBooks shows $1,012.50 owed, this app shows $2,762.50.",
    ]);
  });
});
