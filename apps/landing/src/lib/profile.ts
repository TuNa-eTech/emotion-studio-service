import { loadBilling } from "./billing.ts";
import { profileBalance } from "./trial.ts";
import { Entitlement, User } from "@app-hub/contracts";
import { account, showAccountLink } from "./account.ts";
import { rememberSession, SESSION_HINT, signOutChannel } from "./auth.ts";
import { apiOrigin, APP_SLUG, formatDate } from "./hub.ts";

const root = document.querySelector<HTMLElement>("#profile")!;
const find = (selector: string) => root.querySelector<HTMLElement>(selector)!;
const signOut = root.querySelector<HTMLButtonElement>("[data-sign-out]")!;
const copy = root.querySelector<HTMLButtonElement>(".copy")!;
const app = `/apps/${APP_SLUG}`;
const plans = { pro: "Pro plan", trial: "Trial plan" };
const credits = new Intl.NumberFormat("en-US");
const expiry = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Ho_Chi_Minh",
});
let pending: AbortController | undefined;
let copyTimer: number | undefined;

function show(view: "loading" | "member" | "guest" | "error") {
  for (const element of root.querySelectorAll<HTMLElement>("[data-view]")) {
    element.hidden = element.dataset["view"] !== view;
  }
  signOut.hidden = view !== "member";
  root.ariaBusy = String(view === "loading");
}

function clearProfile() {
  pending?.abort();
  find("#billing").replaceChildren();
  window.clearTimeout(copyTimer);
  copy.classList.remove("copied");
  find("[data-sign-out-error]").hidden = true;
  for (const field of ["initials", "name", "email", "joined", "id", "copy-status", "plan", "expiration", "credits"]) {
    find(`[data-${field}]`).textContent = "";
  }
  find("[data-joined]").removeAttribute("datetime");
  find("[data-status]").hidden = true;
  find("[data-issue]").hidden = true;
  show("loading");
}

function renderUser(user: User) {
  const name = user.name.trim();
  const parts = (name || user.email).split(/\s+/);
  const initials = parts.length > 1 ? [parts[0]!, parts.at(-1)!] : parts;
  find("[data-initials]").textContent = initials.map((part) => Array.from(part)[0]).join("").toUpperCase();
  find("[data-name]").textContent = name;
  find("[data-name]").hidden = !name;
  find("[data-email]").textContent = user.email;
  find("[data-id]").textContent = user.id;
  const joined = find("[data-joined]");
  joined.setAttribute("datetime", user.createdAt);
  joined.textContent = formatDate(user.createdAt);
}

function renderPlan({ active, plan, expiresAt }: Entitlement) {
  const status = find("[data-status]");
  const end = find("[data-expiration]");
  find("[data-plan]").textContent = plan ? plans[plan] : "No plan";
  if (!plan) {
    end.textContent = "If you have a plan, check that you signed in with the right email.";
    return;
  }

  const expired = !active && expiresAt !== null && Date.parse(expiresAt) <= Date.now();
  status.hidden = false;
  status.classList.toggle("active", active);
  find("[data-status] span").textContent = active ? "Active" : expired ? "Expired" : "Inactive";
  if (expiresAt) {
    const label = active ? "Expires" : expired ? "Expired" : "Expiry date";
    end.textContent = `${label} ${expiry.format(new Date(expiresAt))} (GMT+7)`;
  } else {
    end.textContent = active ? "No expiration date" : "This plan is no longer active.";
  }
}

class SignedOut extends Error {}

async function get<T>(path: string, schema: { parse(input: unknown): T }, signal: AbortSignal): Promise<T> {
  const response = await fetch(`${apiOrigin}/v1/me${path}`, { credentials: "include", cache: "no-store", redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]) });
  if (response.status === 401) throw new SignedOut();
  if (!response.ok) throw new Error("Không tải được dữ liệu tài khoản.");
  return schema.parse(await response.json());
}

async function loadProfile() {
  clearProfile();
  pending = new AbortController();
  const { signal } = pending;
  try {
    const user = await get("", User, signal);
    if (signal.aborted) return;
    // Một phần gặp lỗi vẫn xem được phần còn lại. Không coi lỗi tải là hết gói hay hết credit.
    const [plan, balance] = await Promise.allSettled([
      get(`${app}/entitlement`, Entitlement, signal),
      get(`${app}/credits`, profileBalance, signal),
    ]);
    if (signal.aborted) return;
    for (const result of [plan, balance]) {
      if (result.status === "rejected" && result.reason instanceof SignedOut) throw result.reason;
    }
    showAccountLink(true);
    renderUser(user);
    if (plan.status === "fulfilled") renderPlan(plan.value);
    else find("[data-plan]").textContent = "Plan unavailable";
    find("[data-credits]").classList.toggle("unavailable-value", balance.status === "rejected");
    find("[data-credits]").textContent = balance.status === "fulfilled" ? credits.format(balance.value.balance) : "Unavailable";
    if (plan.status === "rejected" || balance.status === "rejected") {
      find("[data-issue-message]").textContent = "Some details couldn’t be loaded.";
      find("[data-issue]").hidden = false;
    }
    show("member");
    void loadBilling(find("#billing"), user.id, signal, () => {
      if (!signal.aborted) void loadProfile();
    });
  } catch (error) {
    if (signal.aborted) return;
    if (error instanceof SignedOut) {
      rememberSession(null);
      showAccountLink(false);
      show("guest");
    } else {
      show("error");
    }
  }
}

copy.addEventListener("click", async () => {
  const text = find("[data-id]").textContent;
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    copy.classList.add("copied");
    find("[data-copy-status]").textContent = "Account ID copied.";
  } catch {
    find("[data-copy-status]").textContent = "Select the account ID to copy it manually.";
  }
  window.clearTimeout(copyTimer);
  copyTimer = window.setTimeout(() => {
    copy.classList.remove("copied");
    find("[data-copy-status]").textContent = "";
  }, 3000);
});

signOut.addEventListener("click", async () => {
  signOut.disabled = true;
  find("[data-sign-out-error]").hidden = true;
  try {
    await account.signOut();
    clearProfile();
    location.replace("/");
  } catch {
    find("[data-sign-out-error]").hidden = false;
    signOut.disabled = false;
  }
});

for (const button of root.querySelectorAll("[data-retry]")) button.addEventListener("click", loadProfile);
window.addEventListener("account:signed-in", loadProfile);
signOutChannel?.addEventListener("message", () => {
  clearProfile();
  showAccountLink(false);
  show("guest");
});
window.addEventListener("storage", (event) => {
  if (event.key === SESSION_HINT || event.key === null) void loadProfile();
});
// Khi trình duyệt khôi phục trang bằng nút Back, luôn kiểm tra lại phiên trước khi hiện dữ liệu riêng.
window.addEventListener("pagehide", clearProfile);
window.addEventListener("pageshow", (event) => {
  if (event.persisted) void loadProfile();
});
void loadProfile();
