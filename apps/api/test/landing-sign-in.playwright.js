// Chạy sau khi bật API và landing local bằng `pnpm dev`, trong phiên trình duyệt mới.
// playwright-cli open http://localhost:4321/
// playwright-cli run-code --filename=apps/api/test/landing-sign-in.playwright.js
async function _checkLandingSignIn(page) {
  const start = page.url();
  if (new URL(start).hostname !== "localhost") throw new Error("Chỉ thử mã email trên máy local.");
  const header = page.getByRole("banner");
  const dialog = page.locator("#account");
  const email = "tester@localhost.test";

  await header.getByRole("button", { name: "Sign in" }).click();
  await dialog.getByRole("button", { name: "Email me a code" }).click();
  await dialog.getByRole("textbox", { name: "Email address" }).fill(email);
  await dialog.getByRole("button", { name: "Send code" }).click();
  await dialog.getByRole("textbox", { name: "Six-digit code from your email" }).fill("000000");
  await dialog.getByRole("button", { name: "Sign in", exact: true }).click();

  // Vừa đăng nhập xong phải trở về trang đang xem, không hiện nút đăng xuất.
  await dialog.waitFor({ state: "hidden", timeout: 5000 });
  if (page.url() !== start) throw new Error("Đăng nhập làm đổi trang.");
  await header.getByRole("button", { name: "Account", exact: true }).click();
  await dialog.getByText(email, { exact: true }).waitFor();
  await dialog.getByRole("button", { name: "Sign out" }).click();
  await dialog.waitFor({ state: "hidden" });
  await header.getByRole("button", { name: "Sign in" }).waitFor();
}
