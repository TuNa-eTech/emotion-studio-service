import { test } from "node:test";
import assert from "node:assert/strict";
import { day, extendDay, paymentAmount } from "../src/components/grants/values.ts";

test("số tiền theo đồng hoặc cent, không làm tròn hay nhầm dấu phân cách", () => {
  assert.equal(paymentAmount(" 250000 ", "VND"), 250000);
  assert.equal(paymentAmount("250.000", "VND"), NaN);
  assert.equal(paymentAmount("25.01", "USD"), 2501);
  assert.equal(paymentAmount("10,5", "USD"), 1050);
  assert.equal(paymentAmount("7", "USD"), 700);
  for (const value of ["-1", "1.000", "1e6", "0,009", ""]) assert.equal(paymentAmount(value, "USD"), NaN);
});

test("gia hạn từ ngày hiện tại nếu đã hết hạn, không mất ngày còn lại của license", () => {
  assert.equal(extendDay("2000-01-01", 30), extendDay("", 30));
  assert.equal(extendDay("", 0), day(new Date()));
  assert.equal(extendDay("2096-02-28", 1), "2096-02-29");
  assert.equal(extendDay("2099-12-31", 30), "2100-01-30");
});
