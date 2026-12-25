import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [cloudflare()],
  // Cổng cố định vì landing, CMS và app desktop trỏ tới địa chỉ này khi chạy local.
  // Tắt CORS của Vite: nó trả lời preflight thay Worker và thiếu Allow-Credentials.
  server: { port: 8787, strictPort: true, cors: false },
});
