/**
 * Chuyển /api/* sang entrypoint quản trị của Worker API; phần còn lại là file tĩnh.
 * Không kiểm tra đăng nhập ở đây: Worker API tự xác thực JWT của Cloudflare Access trong header.
 */
export default {
  fetch: (request, env) => env.API.fetch(request),
} satisfies ExportedHandler<Env>;
