import {
  AgentModelSettings,
  callingKey,
  type Connection,
  type ModelApproval,
  type ProbeCheck,
  type AgentSettings,
  providerUrl,
} from "@app-hub/contracts";

type Model = AgentModelSettings;

export function connectionProblem(account?: Connection) {
  if (!account) return "Kết nối không còn trong ứng dụng. Hãy chọn kết nối khác.";
  if (!account.enabled) return "Kết nối đã tắt. Hãy chọn kết nối khác.";
  switch (account.provider) {
    case "runway":
      return "Runway chưa hỗ trợ Emotion. Hãy đổi kết nối để viết code.";
    case "simulated":
      return ["development", "test"].includes(account.environment) ? "" : "Chỉ dùng mô phỏng ở máy cục bộ.";
    case "custom":
      return account.baseUrl && providerUrl(account.baseUrl) ? "" : "Kiểm tra URL API của kết nối.";
    case "vilao":
      return "";
  }
}

// Cùng ngưỡng mở lượt với checkFunds trong agent/turns.
export const minimumCredits = (ceiling: number) => Math.ceil(ceiling / 5);

export function sameTarget(a: Model, b: Model) {
  return (
    a.providerAccountId === b.providerAccountId &&
    a.model === b.model &&
    callingKey(a.calling) === callingKey(b.calling)
  );
}

export function hasApproval(m: Model, approvals: ModelApproval[]) {
  return approvals.some(
    (a) =>
      a.capability === "agent.chat.v1" &&
      a.providerAccountId === m.providerAccountId &&
      a.model === m.model &&
      a.mapping === callingKey(m.calling),
  );
}

export function modelErrors(m: Model, models: Model[]) {
  const errors: string[] = [];
  if (!/^[a-z0-9-]{1,40}$/.test(m.id)) errors.push("Mã model gồm 1–40 chữ thường, số hoặc gạch nối.");
  else if (models.filter((x) => x.id === m.id).length > 1) errors.push("Mã model bị trùng.");
  if (!m.name.trim()) errors.push("Nhập tên hiển thị.");
  if (!AgentModelSettings.shape.model.safeParse(m.model).success) errors.push("Kiểm tra tên model tại nhà cung cấp.");
  if (m.maxOutputTokens < 1024 || m.maxOutputTokens >= m.contextTokens)
    errors.push("Đầu ra tối đa phải từ 1.024 token và nhỏ hơn ngữ cảnh.");
  if (m.efforts.length ? !m.defaultEffort || !m.efforts.includes(m.defaultEffort) : m.defaultEffort !== null)
    errors.push("Chọn mức suy nghĩ mặc định trong các mức đang bật.");
  const result = AgentModelSettings.safeParse(m);
  if (!result.success && !errors.length) {
    const field = result.error.issues[0]?.path[0];
    errors.push(
      field === "price"
        ? "Kiểm tra giá mỗi triệu token."
        : field === "ceilingCredits"
          ? "Trần mỗi tin phải từ 1 đến 1.000.000.000 credit."
          : field === "providerAccountId"
            ? "Chọn kết nối hợp lệ."
            : "Kiểm tra giới hạn và thông tin model.",
    );
  }
  return errors;
}

export function targetProblem(m: Model, accounts: Connection[], approvals: ModelApproval[]) {
  const a = accounts.find((c) => c.id === m.providerAccountId);
  return (
    connectionProblem(a) ||
    (a?.provider !== "simulated" && !hasApproval(m, approvals) ? "Chưa duyệt cách gọi này." : "")
  );
}

export function publishProblems(v: AgentSettings, accounts: Connection[], approvals: ModelApproval[]) {
  if (!v.enabled) return [];
  const errors: string[] = [];
  const active = v.models.filter((m) => m.enabled);
  if (!v.dailyMicros) errors.push("Ngân sách ngày đang bằng 0. Đặt ngân sách trước khi bật Emotion.");
  if (active.filter((m) => m.isDefault).length !== 1) errors.push("Chọn đúng một model mặc định đang bật.");
  for (const m of active) {
    const issues = modelErrors(m, v.models);
    if (!m.price.inputMicros || !m.price.outputMicros) issues.push("Giá đầu vào và đầu ra phải lớn hơn 0.");
    const problem = targetProblem(m, accounts, approvals);
    if (problem) issues.push(problem);
    if (issues.length) errors.push((m.name || m.id) + " — " + issues.join(" "));
  }
  return errors;
}

// Đối chiếu đầy đủ từng bước của luồng thử. Đóng kết nối sớm không phải là duyệt thành công.
export function probeResult(m: Model, checks: ProbeCheck[]) {
  if (checks.some((c) => c.status === "failed")) return "failed";
  const efforts = m.calling.reasoningEffort && m.efforts.length > 0;
  const levels = { low: "Thấp", medium: "Vừa", high: "Cao" };
  const expected = [
    "Trả lời từng phần",
    "Dùng kết quả công cụ",
    "Hai công cụ",
    "Nhận biết ảnh",
    "Số token và bộ nhớ đệm",
    ...(efforts ? m.efforts.map((k) => "Suy nghĩ · " + levels[k]) : ["Mức suy nghĩ"]),
  ];
  if (
    checks.length !== expected.length ||
    expected.some((name, i) => {
      const step = checks[i];
      if (!step || step.name !== name) return true;
      const skip = (i === 3 && !m.vision) || (i === 5 && !efforts);
      return skip
        ? step.status !== "skipped"
        : step.status === "skipped" || step.calls < (i === 1 ? 2 : 1) || (i === 1 && step.status !== "passed");
    })
  )
    return "incomplete";
  return checks.some((c) => c.status === "warning" || c.estimated) ? "warning" : "passed";
}
