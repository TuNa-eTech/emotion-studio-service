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
  await header.getByRole("link", { name: "Account", exact: true }).click();
  await page.waitForURL("**/profile/");
  const profile = page.getByRole("main");
  await profile.getByText(email, { exact: true }).waitFor();
  await profile.getByText("Available AI credits", { exact: true }).waitFor();

  // Cookie vẫn hợp lệ khi thiếu gợi ý trên thanh điều hướng. Phải xóa hồ sơ cả ở tab khác.
  await page.evaluate(() => localStorage.removeItem("emotion-studio.session-expiry"));
  const other = await page.context().newPage();
  await other.goto(page.url());
  await other.getByRole("main").getByText(email, { exact: true }).waitFor();
  await profile.getByRole("button", { name: "Sign out" }).click();
  await page.waitForURL(new URL("/", start).href);
  await other.getByRole("main").getByRole("button", { name: "Sign in" }).waitFor({ timeout: 5000 });
  if ((await other.getByRole("main").textContent()).includes(email)) throw new Error("Tab kia còn giữ email.");
  await other.close();
  await header.getByRole("button", { name: "Sign in" }).waitFor();
  await page.goto(new URL("/profile/", start).href);
  await profile.getByRole("button", { name: "Sign in" }).waitFor();
  if (await profile.getByText(email).isVisible()) throw new Error("Còn hiện email sau khi đăng xuất.");
}
