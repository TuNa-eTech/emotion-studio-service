import type { createFirebase, FirebaseSession } from "./firebase.ts";

const MESSAGES: Record<string, string> = {
  INVALID_OTP: "That code is incorrect. Check the latest email we sent you.",
  OTP_EXPIRED: "That code has expired. Request a new one.",
  TOO_MANY_ATTEMPTS: "Too many incorrect attempts. Request a new code.",
  INVALID_FIREBASE_TOKEN: "We couldn’t confirm your sign-in. Please try again.",
  EMAIL_NOT_VERIFIED: "Your account needs a verified email address. Try another method.",
  invalid_request: "That code is incorrect. Check the code shown in the app.",
  expired_token: "That code has expired. Get a new one in the app.",
  device_code_already_processed: "That code has already been used. Get a new one in the app.",
};

type Session = { user: { email: string }; session: { expiresAt: string } };
type Step = "signin" | "verify" | "email" | "otp" | "code" | "confirm" | "approved" | "denied" | "loading" | "retry";
type Handler = (data: FormData, action: string | null) => Promise<void>;

// Chỉ nhớ hạn phiên để đổi chữ trên nút mà không gọi API mỗi lượt xem.
// Khi mở hộp thoại luôn hỏi API bằng cookie, kể cả khi trình duyệt chặn localStorage.
export const SESSION_HINT = "emotion-studio.session-expiry";
// Cookie vẫn có thể hợp lệ khi không còn hạn phiên trong localStorage.
// Xóa khóa đã mất không phát sự kiện storage cho các tab đang mở hồ sơ.
export const signOutChannel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("emotion-studio.sign-out");

export function hasSessionHint(): boolean {
  try {
    return Number(localStorage.getItem(SESSION_HINT)) > Date.now();
  } catch {
    return false;
  }
}

export function rememberSession(session: Session | null) {
  try {
    if (session) localStorage.setItem(SESSION_HINT, String(Date.parse(session.session.expiresAt)));
    else localStorage.removeItem(SESSION_HINT);
  } catch {
    // Trình duyệt có thể chặn lưu trữ.
  }
}

/** Dùng chung các bước đăng nhập. Mỗi nơi tự quyết định làm gì khi API đã xác nhận phiên. */
export function setupAuth(root: HTMLElement, onSignedIn: (email: string) => void | Promise<void>) {
  const steps = [...root.querySelectorAll<HTMLElement>("[data-step]")];
  const forms = root.querySelectorAll("form");
  const errorText = root.querySelector<HTMLElement>("[data-error]")!;
  const noticeText = root.querySelector<HTMLElement>("[data-notice]")!;
  const config = root.dataset["firebase"];
  let firebase: ReturnType<typeof createFirebase> | undefined;
  let pending: FirebaseSession | undefined;
  let email = "";

  function show(step: Step) {
    for (const element of steps) element.hidden = element.dataset["step"] !== step;
    root.querySelector<HTMLInputElement>(`[data-step="${step}"] input`)?.focus();
  }

  function setText(selector: string, text: string) {
    for (const element of root.querySelectorAll<HTMLElement>(selector)) element.textContent = text;
  }

  function reset() {
    pending = undefined;
    email = "";
    for (const form of forms) form.reset();
    errorText.textContent = "";
    noticeText.textContent = "";
    setText("[data-verify-email]", "");
  }

  async function call<T>(path: string, body?: unknown): Promise<T> {
    const response = await fetch(`${root.dataset["api"]}/auth${path}`, {
      credentials: "include",
      cache: "no-store",
      ...(body !== undefined && {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
    }).catch(() => {
      throw new Error("Couldn’t reach the server. Check your connection and try again.");
    });
    const data = await response.json().catch(() => null);
    if (response.ok) return data as T;
    if (response.status === 429) throw new Error("Too many attempts. Wait a minute and try again.");
    throw new Error(MESSAGES[data?.code ?? data?.error] ?? "We couldn’t complete your request. Please try again.");
  }

  async function proceed(): Promise<boolean> {
    const session = await call<Session | null>("/get-session");
    rememberSession(session);
    if (session) {
      reset();
      await onSignedIn(session.user.email);
      return true;
    }
    // Chỉ tải SDK khi cần đăng nhập. Nếu không tải được, vẫn dùng được mã qua email.
    if (config && !firebase) {
      try {
        const { createFirebase } = await import("./firebase.ts");
        firebase = createFirebase(JSON.parse(config));
        root.querySelector<HTMLButtonElement>('[data-step="email"] [value="back"]')!.hidden = false;
      } catch {
        noticeText.textContent = "Google and password sign-in are unavailable. Use an email code to sign in.";
      }
    }
    show(firebase ? "signin" : "email");
    return false;
  }

  async function signOut() {
    await call("/sign-out", {});
    rememberSession(null);
    signOutChannel?.postMessage(null);
    reset();
  }

  async function confirmSession() {
    if (!(await proceed())) {
      throw new Error("Your session couldn’t be saved. Allow cookies for this site and try again.");
    }
  }

  /** Đổi phiên Firebase lấy cookie của API. API chỉ nhận email đã xác minh, nên chưa thì gửi thư trước. */
  async function finish(user: FirebaseSession) {
    if (!user.email) throw new Error("This account didn’t share an email address. Try another method.");
    if (!user.emailVerified) {
      pending = user;
      setText("[data-verify-email]", user.email);
      show("verify");
      return firebase!.sendVerification(user);
    }
    pending = undefined;
    await call("/sign-in/firebase", { idToken: await firebase!.idToken(user) });
    await confirmSession();
  }

  function onSubmit(name: string, handler: Handler) {
    const form = root.querySelector<HTMLFormElement>(`form[data-action="${name}"], form[data-step="${name}"]`);
    form?.addEventListener("submit", async (event) => {
      event.preventDefault();
      const buttons = root.querySelectorAll("button");
      errorText.textContent = "";
      noticeText.textContent = "";
      for (const button of buttons) button.disabled = true;
      try {
        await handler(new FormData(form), event.submitter?.getAttribute("value") ?? null);
      } catch (error) {
        errorText.textContent = error instanceof Error ? error.message : "We couldn’t complete your request. Please try again.";
      } finally {
        for (const button of buttons) button.disabled = false;
      }
    });
  }

  onSubmit("google", async () => finish(await firebase!.withGoogle()));
  onSubmit("password", async (data, action) => {
    const address = String(data.get("email")).trim();
    const password = String(data.get("password"));
    switch (action) {
      case "code":
        root.querySelector<HTMLInputElement>("#email")!.value = address;
        return show("email");
      case "reset":
        if (!address) throw new Error("Enter your email address first.");
        await firebase!.resetPassword(address);
        noticeText.textContent = `If ${address} has an account, we’ve sent a link to reset the password.`;
        return;
      case "register":
        return finish(await firebase!.register(address, password));
      default:
        return finish(await firebase!.withPassword(address, password));
    }
  });
  onSubmit("verify", async (_data, action) => {
    if (action === "back" || !pending) {
      pending = undefined;
      return show("signin");
    }
    if (action === "resend") {
      await firebase!.sendVerification(pending);
      noticeText.textContent = "We sent a new link.";
      return;
    }
    if (!(await firebase!.isVerified(pending))) {
      throw new Error("Your email isn’t verified yet. Open the link we sent, then try again.");
    }
    await finish(pending);
  });
  onSubmit("email", async (data, action) => {
    if (action === "back") return show("signin");
    email = String(data.get("email")).trim();
    await call("/email-otp/send-verification-otp", { email, type: "sign-in" });
    show("otp");
  });
  onSubmit("otp", async (data, action) => {
    if (action === "back") {
      root.querySelector<HTMLInputElement>("#otp")!.value = "";
      return show("email");
    }
    await call("/sign-in/email-otp", { email, otp: String(data.get("otp")).trim() });
    await confirmSession();
  });

  return { onSubmit, proceed, call, signOut, show, reset, setText };
}
