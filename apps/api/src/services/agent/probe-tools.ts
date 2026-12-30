import type { AgentCall, AssistantMessage } from "@app-hub/contracts";

// Chỉ đọc dữ liệu mẫu. Như Chat dự án, để model tự chọn lệnh qua tool_choice=auto.
const scene = {
  name: "read_scene",
  description: "Đọc tiêu đề của một cảnh trong dự án mẫu. Truyền tên cảnh vào name. Kết quả là nguyên văn tiêu đề.",
  key: "name",
  value: "intro",
};
const project = {
  name: "read_project",
  description: "Đọc bố cục dự án mẫu. Truyền outline vào part để lấy danh sách cảnh theo thứ tự phát.",
  key: "part",
  value: "outline",
};
const single = [scene];
const pair = [scene, project];

export function toolProbe(both: boolean): AgentCall {
  return {
    messages: [
      {
        role: "system",
        content:
          "Bạn đang hỗ trợ biên tập một dự án video mẫu trong Emotion Studio. Chỉ các hàm được cung cấp mới đọc được dữ liệu dự án. Hãy gọi hàm trực tiếp, đợi kết quả rồi trả lời. Không viết lệnh thành văn bản.",
      },
      {
        role: "user",
        content: both
          ? 'Đọc tiêu đề cảnh intro và bố cục dự án. Gọi đồng thời read_scene với {"name":"intro"} và read_project với {"part":"outline"}, mỗi hàm đúng một lần trong cùng phản hồi.'
          : 'Tiêu đề của cảnh intro là gì? Gọi read_scene đúng một lần với {"name":"intro"}. Khi nhận kết quả, chỉ chép nguyên văn tiêu đề, không gọi thêm hàm.',
      },
    ],
    tools: (both ? pair : single).map(({ name, description, key, value }) => ({
      type: "function",
      function: {
        name,
        description,
        parameters: {
          type: "object",
          properties: { [key]: { type: "string", enum: [value] } },
          required: [key],
          additionalProperties: false,
        },
      },
    })),
    toolChoice: "auto",
  };
}

export const sampleCalls = pair.map(({ name, key, value }) => ({
  function: { name, arguments: JSON.stringify({ [key]: value }) },
}));

// Chỉ ghi kết luận cố định. Không chuyển tên, đối số hay nội dung do nhà cung cấp trả về vào nhật ký.
export function toolProblem(message: AssistantMessage, both: boolean): string | undefined {
  const calls = message.tool_calls;
  if (message.function_call) return "Nhà cung cấp trả function_call kiểu cũ. Cần phản hồi có tool_calls.";
  const expected = both ? pair : single;
  if (!calls?.length) {
    if (message.refusal) return "Nhà cung cấp báo từ chối yêu cầu gọi công cụ.";
    if (expected.some((t) => message.content?.includes(t.name)))
      return "Tên công cụ chỉ xuất hiện trong văn bản. Không nhận được lệnh tool_calls để thực thi.";
    return "Nhận được văn bản nhưng thiếu lệnh tool_calls. Kiểm tra hỗ trợ gọi công cụ tự động.";
  }
  if (calls.length > expected.length) return "Model gọi sai số lượng công cụ.";
  const seen = new Set<string>();
  for (const { function: fn } of calls) {
    const spec = expected.find((t) => t.name === fn.name);
    if (!spec) {
      if (expected.some((t) => fn.name.endsWith(t.name)))
        return "Lệnh có thêm tiền tố nên sai tên công cụ. Kiểm tra cách nhà cung cấp chuyển tên hàm.";
      return "Model gọi sai tên công cụ.";
    }
    if (seen.has(fn.name)) return "Model gọi trùng công cụ.";
    seen.add(fn.name);
    let args;
    try {
      args = JSON.parse(fn.arguments);
    } catch {
      return "Đối số công cụ không phải JSON hợp lệ. Kiểm tra cách ghép các phần trả về.";
    }
    if (
      !args ||
      typeof args !== "object" ||
      Array.isArray(args) ||
      Object.keys(args).length !== 1 ||
      args[spec.key] !== spec.value
    )
      return "Model gọi đúng tên nhưng sai đối số công cụ.";
  }
}
