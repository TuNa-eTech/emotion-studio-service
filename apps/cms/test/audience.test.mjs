import { test } from "node:test";
import assert from "node:assert/strict";
import { audienceLabel } from "../src/components/ai/audience-label.ts";

test("chỉ danh mục chặn mua khi nhóm trống", () => {
  const empty = { audience: { mode: "selected", userIds: [] } };
  assert.equal(audienceLabel(empty, "catalog"), "Nhóm trống, chặn tạo AI và mua mới");
  assert.equal(audienceLabel(empty, "agent"), "Nhóm trống, chưa ai được dùng");
});
