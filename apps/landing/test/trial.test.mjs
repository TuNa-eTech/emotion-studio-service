import assert from "node:assert/strict";
import test from "node:test";
import { profileAccess, profileBalance, trialRows } from "../src/lib/trial.ts";

const access = {
  plan: "trial", enabled: true, availableCredits: 42, periodCredits: 42, heldCredits: 0,
  topUpCredits: 0, manualCredits: 0, lockedCredits: 0, expiredCredits: 0, periodEnd: null,
};
const chat = { kind: "chat", limit: 5, used: 1, held: 1, resetsAt: null };

test("Trial messages exclude holds and disappear when disabled", () => {
  assert.deepEqual(trialRows([chat]), [{ ...chat, label: "messages", left: 3 }]);
  assert.deepEqual(trialRows([{ ...chat, limit: 0, used: 0, held: 0 }]), []);
});

test("future quotas leave the balance and known Trial rows available", () => {
  const quotas = [{ ...chat, kind: "image" }, { kind: "future" }, chat];
  assert.equal(profileBalance.parse({ balance: 42, quotas }).balance, 42);
  const result = profileAccess.parse({ ...access, quotas });
  assert.deepEqual(trialRows(result.quotas).map(row => row.label), ["images", "messages"]);
  assert.equal(profileAccess.safeParse({ ...access, quotas: [{ ...chat, held: -1 }] }).success, false);
});
