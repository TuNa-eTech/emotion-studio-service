import {
  BillingOffers,
  CheckoutSession,
  CheckoutState,
  CreateCheckout,
  Id,
  PortalSession,
  Timestamp,
} from "@app-hub/contracts";
import { z } from "zod";
import { apiOrigin, APP_SLUG } from "./hub.ts";
import { polarDestination } from "./payment.ts";

// Cấu trúc AiAccess của core. API cũ thiếu dữ liệu thì giữ phần gói và số dư cũ.
const count = z.int().nonnegative();
const Access = z.object({
  plan: z.enum(["free", "trial", "pro"]),
  enabled: z.boolean(),
  availableCredits: count,
  periodCredits: count,
  topUpCredits: count,
  manualCredits: count,
  expiredCredits: count,
  heldCredits: count,
  lockedCredits: count,
  periodEnd: Timestamp.nullable(),
  quotas: z.array(
    z.object({
      kind: z.enum(["image", "video", "audio"]),
      used: count,
      held: count,
      limit: count,
      resetsAt: Timestamp.nullable(),
    }),
  ),
});
const entries = z.array(
  z.object({
    id: Id,
    createdAt: Timestamp,
    kind: z.string(),
    source: z.string().nullable().optional(),
    amount: z.int(),
  }),
);
const pending = z.object({ body: CreateCheckout, id: Id.optional() });
const base = apiOrigin + "/v1/me/apps/" + APP_SLUG;
const fmt = (n: number) => n.toLocaleString("en-US");
const when = (s: string) => new Date(s).toLocaleString("en-US");
let returned = Id.safeParse(history.state?.checkout).data;
function node<K extends keyof HTMLElementTagNameMap>(tag: K, text = "") {
  const el = document.createElement(tag);
  el.textContent = text;
  return el;
}
function button(label: string, action: () => void, primary = false) {
  const b = node("button", label);
  b.type = "button";
  b.className = primary ? "button" : "button secondary";
  b.onclick = action;
  return b;
}
class HttpError extends Error {
  constructor(readonly status: number) {
    super();
  }
}
async function api<T extends z.ZodType>(
  schema: T,
  path: string,
  signal: AbortSignal,
  body?: unknown,
): Promise<z.infer<T>> {
  const response = await fetch(base + path, {
    credentials: "include",
    cache: "no-store",
    redirect: "error",
    referrerPolicy: "no-referrer",
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    ...(body === undefined
      ? {}
      : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });
  if (!response.ok) throw new HttpError(response.status);
  return schema.parse(await response.json());
}
function historyList(signal: AbortSignal) {
  const details = node("details"),
    list = node("ul");
  let before = "";
  const more = button("Load entries", async () => {
    more.disabled = true;
    try {
      const rows = await api(entries, "/credits/entries?limit=10" + (before ? "&before=" + before : ""), signal);
      for (const e of rows)
        list.append(
          node("li", when(e.createdAt) + " / " + (e.source ?? "Credits") + " / " + e.kind + " " + fmt(e.amount)),
        );
      if (!rows.length && !before) list.append(node("li", "No entries yet."));
      before = rows.at(-1)?.id ?? "";
      more.hidden = rows.length < 10;
      more.textContent = "Load older entries";
    } catch {
      more.textContent = "Couldn’t load entries. Retry";
    } finally {
      more.disabled = false;
    }
  });
  details.append(node("summary", "Credit history"), list, more);
  return details;
}
export async function loadBilling(root: HTMLElement, user: string, signal: AbortSignal, reload: () => void) {
  const key = "billing:" + base + ":" + user;
  const status = node("div"),
    offers = node("div"),
    notice = node("p");
  root.replaceChildren(status, node("p", "Checking your plan…"));
  let saved: z.infer<typeof pending> | undefined;
  let storage = true;
  try {
    saved = pending.safeParse(JSON.parse(sessionStorage.getItem(key) ?? "null")).data;
  } catch {
    storage = false;
  }
  const id = returned ?? saved?.id;
  // Chỉ đọc quyền sau khi biết kết quả đơn, tránh dùng số dư trước lúc cấp.
  const [state] = await Promise.allSettled([
    id ? api(CheckoutState, "/billing/checkouts/" + id, signal) : Promise.resolve(null),
  ]);
  if (signal.aborted) return;
  const result = await Promise.allSettled([
    api(Access, "/ai/access", signal),
    api(BillingOffers, "/billing/offers", signal),
  ]);
  if (signal.aborted) return;
  if (
    [...result, state].some((r) => r.status === "rejected" && r.reason instanceof HttpError && r.reason.status === 401)
  ) {
    root.replaceChildren(node("p", "Session expired. Sign in again."), button("Refresh account", reload));
    return;
  }
  const [access, prices] = result;
  root.replaceChildren(status);
  let blocked = false;
  if (id) {
    const order = state.status === "fulfilled" ? state.value : null;
    if (!order || order.id !== id) {
      blocked = true;
      status.append(
        node("strong", "Unable to verify this checkout. Check again before paying."),
        button("Check payment", reload),
      );
    } else {
      const messages = {
        open: "Checkout is open. Payment hasn’t been confirmed.",
        processing: "Confirming payment and credits. Please don’t pay again.",
        review: "Your payment needs review. Please don’t pay again.",
        failed: "Payment failed.",
        expired: "Checkout expired.",
        paid: "Payment confirmed.",
      };
      status.append(
        node(
          "strong",
          messages[order.status] +
            (order.status === "paid" && order.credits !== null ? " " + fmt(order.credits) + " credits granted." : ""),
        ),
      );
      blocked = ["processing", "review", "open"].includes(order.status);
      if (blocked) {
        status.append(button("Check payment", reload));
        // Chỉ hỏi trạng thái, không gửi lại giao dịch.
        if (order.status !== "review") {
          let remaining = 12;
          const poll = async () => {
            if (signal.aborted || busy) return;
            try {
              const latest = await api(CheckoutState, "/billing/checkouts/" + id, signal);
              if (latest.id !== id || signal.aborted || busy) return;
              if (latest.status !== order.status) {
                reload();
                return;
              }
              if (--remaining > 0) window.setTimeout(poll, 5000);
            } catch {
              /* Có thể kiểm tra thủ công sau khi mạng phục hồi. */
            }
          };
          window.setTimeout(poll, 5000);
        }
      } else {
        if (returned) history.replaceState(null, "", "/profile/");
        returned = undefined;
        if (saved?.id === id) {
          try {
            sessionStorage.removeItem(key);
          } catch {
            storage = false;
          }
          saved = undefined;
        }
        if (order.status === "paid") status.append(button("Refresh balance", reload));
      }
    }
  }
  const a = access.status === "fulfilled" ? access.value : null;
  const p = prices.status === "fulfilled" ? prices.value : null;
  if (a) {
    const pro = a.plan === "pro";
    const title = document.querySelector<HTMLElement>("[data-plan]")!;
    title.textContent = pro ? "Pro plan" : a.plan === "trial" ? "Trial plan" : "Free plan";
    const credit = document.querySelector<HTMLElement>("[data-credits]")!;
    credit.textContent = fmt(a.availableCredits);
    credit.classList.remove("unavailable-value");
    const dl = node("dl");
    for (const [label, value] of Object.entries({
      "Current period": a.periodCredits,
      "Top-ups": a.topUpCredits,
      "Manual credits": a.manualCredits,
      "On hold": a.heldCredits,
      Locked: a.lockedCredits,
      Expired: a.expiredCredits,
    })) {
      const line = node("div");
      line.append(node("dt", label), node("dd", fmt(value)));
      dl.append(line);
    }
    root.append(dl);
    if (a.periodEnd) root.append(node("p", "Period ends " + when(a.periodEnd)));
    if (a.plan === "free") {
      const expiry = document.querySelector<HTMLElement>("[data-expiration]")!;
      if (document.querySelector<HTMLElement>("[data-status]")!.hidden)
        expiry.textContent = "Personal tools are included.";
    }
    if (!a.enabled && a.plan !== "free") root.append(node("p", "Emotion generation is unavailable."));
    if (a.lockedCredits || (!pro && a.topUpCredits))
      root.append(node("p", "Locked credits cannot be spent. Unused top-ups require active Pro."));
    for (const q of a.quotas)
      root.append(
        node(
          "p",
          "Trial " +
            q.kind +
            ": " +
            fmt(Math.max(0, q.limit - q.used - q.held)) +
            " of " +
            fmt(q.limit) +
            " left, " +
            fmt(q.held) +
            " on hold." +
            (q.resetsAt ? " Resets " + when(q.resetsAt) : ""),
        ),
      );
    root.append(historyList(signal));
  }
  root.append(offers, notice);
  let busy = false;
  async function navigate(body?: CreateCheckout) {
    if (busy || signal.aborted) return;
    busy = true;
    const controls = root.querySelectorAll("button,input");
    controls.forEach((c) => c.setAttribute("disabled", ""));
    notice.textContent = "Opening Polar…";
    try {
      let url: string;
      if (body) {
        sessionStorage.setItem(key, JSON.stringify({ body, id: saved?.id }));
        const session = await api(CheckoutSession, "/billing/checkouts", signal, body);
        if (signal.aborted) return;
        sessionStorage.setItem(key, JSON.stringify({ body, id: session.id }));
        url = session.url;
      } else url = (await api(PortalSession, "/billing/portal", signal, {})).url;
      if (!signal.aborted) location.assign(polarDestination(url));
    } catch (error) {
      if (signal.aborted) return;
      const rejected = error instanceof HttpError && [400, 403, 404, 409, 422, 503].includes(error.status);
      if (body && error instanceof HttpError && [400, 403, 404, 422].includes(error.status) && !saved?.id) {
        try {
          sessionStorage.removeItem(key);
        } catch {
          /* Bộ nhớ bị chặn. */
        }
      }
      notice.textContent =
        !body && error instanceof HttpError && error.status === 404
          ? "No billing account found."
          : rejected
            ? "Polar is unavailable for this account or plan. Refresh before trying again."
            : "Couldn’t open Polar. Check your connection and browser storage.";
      if (body) offers.replaceChildren(button("Check checkout", reload));
      controls.forEach((c) => c.removeAttribute("disabled"));
      busy = false;
    }
  }
  if (!p || !a) offers.append(node("p", "Plan options are unavailable."), button("Try again", reload));
  else if (!p.enabled) offers.append(node("p", "New purchases are paused."));
  else if (!storage) offers.append(node("p", "Enable session storage to use checkout."));
  else if (saved?.body.kind === "topup" && a.plan !== "pro") {
    offers.append(node("p", "An earlier top-up requires active Pro. Check its status before making another purchase."));
  } else if (saved && (!id || (id === saved.id && state.status === "fulfilled" && state.value?.status === "open"))) {
    const body = saved.body;
    offers.append(
      button(
        body.kind === "pro" ? "Resume Pro checkout" : "Resume top-up ($" + body.units + " USD)",
        () => void navigate(body),
        true,
      ),
    );
  } else if (!blocked && !saved) {
    if (a.plan === "pro") {
      if (a.periodEnd && Date.parse(a.periodEnd) <= Date.now())
        offers.append(node("p", "Refresh your plan before topping up."), button("Refresh", reload));
      else {
        const input = node("input"),
          label = node("label", "Top up in USD (" + p.minTopUpUsd + "–" + p.maxTopUpUsd + ")"),
          output = node("strong");
        input.type = "number";
        input.min = String(p.minTopUpUsd);
        input.max = String(p.maxTopUpUsd);
        input.step = "1";
        input.required = true;
        input.value = input.min;
        label.append(input);
        const update = () => {
          output.textContent = input.validity.valid
            ? fmt(input.valueAsNumber * p.creditsPerUsd) + " credits"
            : "Enter a whole amount within the range.";
        };
        input.oninput = update;
        update();
        offers.append(
          label,
          output,
          node("p", fmt(p.creditsPerUsd) + " credits per USD. Unused top-ups carry over and require active Pro."),
          button(
            "Continue to Polar",
            () => {
              if (input.reportValidity())
                void navigate({ kind: "topup", units: input.valueAsNumber, requestKey: crypto.randomUUID() });
            },
            true,
          ),
        );
      }
    } else
      offers.append(
        node("strong", "Pro / $" + (p.proPriceCents / 100).toFixed(2) + " USD per month"),
        node(
          "p",
          fmt(p.proCredits) +
            " Emotion credits each month. Period credits expire at the end of each cycle. Only active Pro members can top up.",
        ),
        button("Upgrade to Pro", () => void navigate({ kind: "pro", requestKey: crypto.randomUUID() }), true),
      );
  }
  if (p || a?.plan === "pro") root.append(button("Manage billing", () => void navigate()));
}
