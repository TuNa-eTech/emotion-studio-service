import assert from "node:assert/strict";
import { test } from "node:test";
import { detectDevice } from "../../apps/landing/src/lib/device-platform.ts";

const mac = { platform: "MacIntel", userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)" };
const windows = { platform: "Win32", userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" };
const linux = { platform: "Linux x86_64", userAgent: "Mozilla/5.0 (X11; Linux x86_64)" };

function hints(platform: string, architecture: string, bitness = "64") {
  return {
    platform,
    async getHighEntropyValues(fields: string[]) {
      assert.deepEqual(fields, ["architecture", "bitness"]);
      return { architecture, bitness };
    },
  };
}

test("phân biệt Apple silicon và Intel bằng thông tin CPU dù cùng báo MacIntel", async () => {
  assert.deepEqual(await detectDevice({ ...mac, userAgentData: hints("macOS", "arm") }), { os: "macos", platform: "macos-arm64" });
  assert.deepEqual(await detectDevice({ ...mac, userAgentData: hints("macOS", "x86") }), { os: "macos", platform: "macos-x64" });
});

test("chỉ nhận diện macOS khi Safari, Firefox hoặc chính sách trình duyệt ẩn CPU", async () => {
  assert.deepEqual(await detectDevice(mac), { os: "macos" });
  assert.deepEqual(await detectDevice({ ...mac, userAgentData: hints("macOS", "") }), { os: "macos" });
  const blocked = { async getHighEntropyValues() { throw new Error("NotAllowedError"); } };
  assert.deepEqual(await detectDevice({ ...mac, userAgentData: blocked }), { os: "macos" });
});

test("gợi ý Windows và Linux x64, loại ARM và x86 32 bit dù chuỗi trình duyệt ghi x64", async () => {
  for (const [browser, os] of [[windows, "windows"], [linux, "linux"]] as const) {
    const expected = { os, platform: `${os}-x64` };
    assert.deepEqual(await detectDevice(browser), expected);
    assert.deepEqual(await detectDevice({ ...browser, userAgentData: hints(os, "x86") }), expected);
    assert.equal(await detectDevice({ ...browser, userAgentData: hints(os, "arm") }), undefined);
    assert.equal(await detectDevice({ ...browser, userAgentData: hints(os, "x86", "32") }), undefined);
    assert.deepEqual(await detectDevice({ ...browser, userAgentData: hints(os, "x86", "") }), { os });
    assert.deepEqual(await detectDevice({ ...browser, userAgent: browser.userAgent + " Chrome/130.0" }), { os });
  }
  assert.equal(await detectDevice({ userAgent: "Mozilla/5.0 (Windows NT 10.0; ARM64)" }), undefined);
  assert.equal(await detectDevice({ userAgent: "Mozilla/5.0 (X11; Linux aarch64)" }), undefined);
});

test("không dò CPU trên điện thoại, máy tính bảng, ChromeOS hay hệ điều hành lạ", async () => {
  let calls = 0;
  for (const browser of [
    { ...mac, maxTouchPoints: 5 },
    { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)" },
    { userAgent: "Mozilla/5.0 (Linux; Android 10; K)" },
    { ...linux, userAgent: "Mozilla/5.0 (X11; CrOS x86_64 14541.0.0)" },
    { userAgent: "unknown" },
  ]) {
    const userAgentData = { async getHighEntropyValues() { calls++; return {}; } };
    assert.equal(await detectDevice({ ...browser, userAgentData }), undefined);
  }
  assert.equal(calls, 0);
  assert.equal(await detectDevice({ ...linux, userAgentData: { mobile: true } }), undefined);
  assert.equal(await detectDevice({ ...linux, userAgentData: { platform: "Android", mobile: false } }), undefined);
});
