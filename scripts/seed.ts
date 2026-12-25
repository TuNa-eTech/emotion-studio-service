/** `pnpm db:seed`: nạp dữ liệu mẫu vào database local. Chạy lại nhiều lần không sao. */
import { environmentFor } from "../config/environments.ts";
import { createHub, seed, TESTER } from "./lib/hub.ts";
import { isUp, withServers } from "./lib/servers.ts";

const environment = environmentFor("development");
const urls = { api: environment.apiOrigin, cms: environment.cmsOrigin };
const run = () => seed(createHub(environment), new TextEncoder().encode("File cài đặt mẫu, không chạy được.\n"));

// `pnpm dev` đang chạy thì dùng luôn; chưa chạy thì tự bật rồi tắt.
const running = await isUp(`${urls.cms}/api/me`);
const token = running ? await run() : await withServers(urls, {}, run);

console.log(`Đã có dữ liệu mẫu. Người dùng: ${TESTER}, mã đăng nhập: 000000\nBearer token: ${token}`);
