import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";
import { devPorts, devStateDir, isolateLocalRegistry, sandboxVite } from "../../config/dev.ts";

isolateLocalRegistry();

export default defineConfig(({ command, mode }) => {
  // Bản development có mã đăng nhập cố định và trùng tên Worker với production, nên không được deploy.
  if (command === "build" && mode === "development") throw new Error("Không build API ở mode development");
  return {
    ...sandboxVite,
    // Chỉ tiến trình API của dev-sandbox nhận các khóa tạm, tách khỏi .dev.vars đang dùng.
    ...(command === "serve" && mode === "development" && process.env["EMOTION_SANDBOX_ENV_DIR"]
      ? { envDir: process.env["EMOTION_SANDBOX_ENV_DIR"] }
      : {}),
    plugins: [
      cloudflare({
        persistState: devStateDir ? { path: devStateDir } : true,
        inspectorPort: devPorts.apiInspector,
      }),
    ],
    // Cổng cố định vì landing, CMS và app desktop trỏ tới địa chỉ này khi chạy local.
    // Tắt CORS của Vite: nó trả lời preflight thay Worker và thiếu Allow-Credentials.
    server: { port: devPorts.api, strictPort: true, cors: false },
  };
});
