import assert from "node:assert/strict";
import { test } from "node:test";
import { paymentDestination, supportedProviders } from "../src/lib/payment.ts";

test("chỉ mở trang thanh toán đúng cổng", () => {
  assert.equal(supportedProviders, "polar,dodo");
  for (const [provider, url] of [
    ["polar", "https://sandbox.polar.sh/checkout/x"],
    ["dodo", "https://checkout.dodopayments.com/session/x"],
    ["dodo", "https://test.checkout.dodopayments.com/session/x"],
  ])
    assert.equal(paymentDestination(url, provider), url);
  for (const [provider, url] of [
    ["polar", "https://checkout.dodopayments.com/x"],
    ["dodo", "https://polar.sh/x"],
    ["dodo", "https://dodopayments.com.evil.test/x"],
    ["dodo", "https://evildodopayments.com/x"],
    ["dodo", "http://checkout.dodopayments.com/x"],
    ["dodo", "https://a:b@checkout.dodopayments.com/x"],
    ["dodo", "https://checkout.dodopayments.com:8443/x"],
  ])
    assert.throws(() => paymentDestination(url, provider));
});
