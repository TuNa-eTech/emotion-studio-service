import { createServer } from "node:http";
import type { TestProject } from "vitest/node";

declare module "vitest" {
  interface ProvidedContext {
    agentServer: string;
  }
}
export default async function setup(project: TestProject) {
  let closed = false;
  const server = createServer((req, res) => {
    req.resume();
    const action = req.url?.split("/")[1];
    if (action === "closed") {
      res.end(String(closed));
      return;
    }
    if (action === "redirect") {
      res.writeHead(307, { Location: "/slow/chat/completions" });
      res.end();
      return;
    }
    if (action === "busy") {
      res.writeHead(429, { "Retry-After": "3" });
      res.end();
      return;
    }
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const bytes = Buffer.from('data: {"choices":[{"delta":{"content":"Đã nhận"}}]}\r\n\r\n');
    const offset = bytes.indexOf("Đ") + 1;
    res.write(bytes.subarray(0, offset));
    const next = setTimeout(() => res.write(bytes.subarray(offset)), 15);
    const end = setTimeout(
      () => {
        if (action === "cut") res.destroy();
        else res.end("data: [DONE]\n\n");
      },
      action === "abort" ? 5000 : 120,
    );
    res.on("close", () => {
      clearTimeout(next);
      clearTimeout(end);
      if (action === "abort" && !res.writableEnded) closed = true;
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Không mở được máy chủ thử");
  project.provide("agentServer", "http://127.0.0.1:" + address.port);
  return () => {
    server.closeAllConnections();
    server.close();
  };
}
