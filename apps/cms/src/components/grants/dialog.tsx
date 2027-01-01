import {
  GrantLookup,
  GrantReceipt,
  GrantTarget,
  ManualGrant,
  ManualSaleRate,
  renewalError,
  StudioPermissions,
} from "@app-hub/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { BadgeCheck, Plus, X } from "lucide-react";
import { Dialog } from "radix-ui";
import { useRef, useState, type ReactElement } from "react";
import { minimumCredits } from "@/components/ai/agent-rules";
import { useAgent, useCatalog } from "@/components/ai/setup";
import { useRead } from "@/components/ai/shared";
import { TextField } from "@/components/form";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { ApiRequestError, request } from "@/lib/api";
import { formatNumber } from "@/lib/format";
import { licensesQuery } from "@/lib/queries";
import { GrantSummary, Recipient } from "./summary";
import { RevokeLicense } from "./revoke";
import { base, day, extendDay, paymentAmount } from "./values";

const titles = { license: "Cấp license", credit: "Cấp credit", sale: "Ghi đơn ngoài hệ thống" };
type Mode = keyof typeof titles;
interface Props {
  app: string;
  mode?: Mode;
  email?: string;
  trigger?: ReactElement;
}

export function GrantDialog({ app, mode = "license", email, trigger }: Props) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const title = email && mode === "license" ? "Cập nhật license" : titles[mode];
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!busy) setOpen(next);
      }}
    >
      <Dialog.Trigger asChild>
        {trigger ?? (
          <Button variant={mode === "sale" ? "default" : "outline"}>
            <Plus />
            {title}
          </Button>
        )}
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="overlay" />
        <Dialog.Content
          className="modal space-y-5 wrap-anywhere"
          aria-describedby={undefined}
          onPointerDownOutside={(event) => event.preventDefault()}
        >
          <div className="flex items-center justify-between gap-3">
            <Dialog.Title className="text-xl font-semibold">{title}</Dialog.Title>
            <Dialog.Close className="icon-button -mr-2" disabled={busy} aria-label="Đóng">
              <X className="size-5" />
            </Dialog.Close>
          </div>
          <Lookup key={app} app={app} mode={mode} initial={email} busy={busy} setBusy={setBusy} />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

interface Flow {
  app: string;
  mode: Mode;
  busy: boolean;
  setBusy: (busy: boolean) => void;
}

function Lookup({ initial, ...props }: Flow & { initial?: string }) {
  const { app, mode } = props;
  const [email, setEmail] = useState(initial ?? "");
  const [error, setError] = useState("");
  const permissions = useRead(app, "permissions", StudioPermissions);
  const result = useQuery({
    queryKey: ["grant-target", app, email],
    queryFn: () => request(GrantTarget, "POST", base(app) + "/lookup", { email }),
    enabled: !!email,
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  if (!email)
    return (
      <form
        className="space-y-5"
        onSubmit={(event) => {
          event.preventDefault();
          const parsed = GrantLookup.safeParse({ email: new FormData(event.currentTarget).get("email") });
          if (!parsed.success) return setError("Nhập đúng địa chỉ email người nhận.");
          setError("");
          setEmail(parsed.data.email);
        }}
      >
        <TextField
          name="email"
          type="email"
          required
          autoComplete="off"
          label="Email người nhận"
          defaultValue={initial}
          placeholder="khach@example.com"
          hint="Có thể cấp trước cho khách chưa đăng nhập. Hãy kiểm tra kỹ địa chỉ email."
        />
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        <div className="flex justify-end">
          <Button type="submit">Tra cứu tài khoản</Button>
        </div>
      </form>
    );
  if (result.isError)
    return (
      <div className="space-y-4">
        <p role="alert">Không tra cứu được tài khoản. Chưa cấp quyền hoặc credit.</p>
        <Button onClick={() => void result.refetch()}>Thử lại</Button>
      </div>
    );
  if (!result.data || permissions.isPending) return <p role="status">Đang tra cứu tài khoản…</p>;
  const review = !!permissions.data?.includes("review");
  if (mode === "sale" && !permissions.data?.includes("view"))
    return <p role="alert">Bạn cần quyền xem và đối soát để ghi đơn ngoài hệ thống.</p>;
  if (mode !== "license" && !review) return <p role="alert">Bạn cần quyền đối soát để cấp credit hoặc ghi đơn.</p>;
  return (
    <Editor
      {...props}
      target={result.data}
      view={!!permissions.data?.includes("view")}
      review={review}
      reset={() => setEmail("")}
    />
  );
}

function SaleRate({ app }: { app: string }) {
  const published = useCatalog(app).data?.published?.settings;
  const rate = published?.scope === "catalog" ? published.value.vndPerUsd : undefined;
  const [value, setValue] = useState("");
  return (
    <div className="grid gap-2">
      <TextField
        name="rate"
        label="Tỷ giá chốt (VND/USD)"
        inputMode="numeric"
        required
        placeholder="Số đồng cho 1 USD"
        value={value}
        onChange={(e) => setValue(e.target.value)}
      />
      {rate && (
        <Button type="button" variant="outline" size="sm" onClick={() => setValue(String(rate))}>
          Dùng tỷ giá danh mục · {formatNumber(rate)}
        </Button>
      )}
    </div>
  );
}

function CreditHint({ app, amount }: { app: string; amount: number }) {
  const agent = useAgent(app);
  const current = agent.data?.published?.settings;
  if (agent.isError) return <p>Chưa kiểm tra được mức tối thiểu của Emotion.</p>;
  if (current?.scope !== "agent" || !current.value.enabled) return null;
  const models = current.value.models.filter((m) => m.enabled);
  const main = models.find((m) => m.isDefault);
  if (!main) return null;
  const min = minimumCredits(main.ceilingCredits);
  return (
    <div className="space-y-1 text-sm" role="status">
      <p>
        Emotion · {main.name} cần tối thiểu {formatNumber(min)} credit khả dụng để bắt đầu một tin.
      </p>
      {amount > 0 && amount < min && (
        <p>Nếu ví trống, riêng khoản cấp này còn thiếu {formatNumber(min - amount)} credit cho model mặc định.</p>
      )}
      {models.length > 1 && (
        <details>
          <summary className="cursor-pointer">Mức tối thiểu theo model</summary>
          {models.map((m) => (
            <p key={m.id}>
              {m.name} · {formatNumber(minimumCredits(m.ceilingCredits))} credit
            </p>
          ))}
        </details>
      )}
      <p>Người nhận vẫn cần thuộc phạm vi cho phép và dịch vụ còn ngân sách.</p>
    </div>
  );
}

function Editor({
  app,
  view,
  mode,
  target: found,
  review,
  reset,
  busy,
  setBusy,
}: Flow & {
  target: GrantTarget;
  review: boolean;
  view: boolean;
  reset: () => void;
}) {
  const client = useQueryClient();
  // Giữ phiên bản đã tra cứu đến hết lần xác nhận, kể cả khi mạng kết nối lại.
  const [target] = useState(found);
  const current = target.license;
  const sale = mode === "sale";
  const [plan, setPlan] = useState(
    mode === "credit" || target.pendingLicense ? "" : mode === "license" && current ? current.plan : "pro",
  );
  const originalDay = current?.expiresAt ? day(new Date(current.expiresAt)) : "";
  const [today] = useState(() => day(new Date()));
  const [end, setEnd] = useState(() => originalDay || (sale && !current ? extendDay("", 30) : ""));
  const [amount, setAmount] = useState(0);
  const [currency, setCurrency] = useState("VND");
  const [draft, setDraft] = useState<ManualGrant>();
  const [saved, setSaved] = useState<GrantReceipt>();
  const [error, setError] = useState("");
  const [uncertain, setUncertain] = useState(false);
  const lock = useRef(false);

  function prepare(form: HTMLFormElement) {
    const fields = new FormData(form);
    const field = (name: string) => String(fields.get(name) ?? "").trim();
    const credits = Number(field("credits"));
    if (!Number.isInteger(credits) || credits < 0 || credits > 10000000 || (!plan && !credits))
      return setError("Nhập số credit nguyên từ 1 đến 10.000.000.");
    const payment = sale
      ? {
          reference: field("reference"),
          channel: field("channel"),
          currency,
          amountMinor: paymentAmount(field("price"), currency),
          feeMinor: paymentAmount(field("fee"), currency),
          ...(currency === "VND" ? { vndPerUsd: paymentAmount(field("rate"), "VND") } : {}),
        }
      : null;
    if (payment && (!payment.channel || !payment.reference)) return setError("Nhập kênh bán và mã đơn.");
    if (payment && (!Number.isSafeInteger(payment.amountMinor) || payment.amountMinor < 1))
      return setError(
        currency === "VND"
          ? "Nhập số đồng nguyên dương, không thêm dấu phân cách."
          : "Nhập số USD dương với tối đa hai chữ số thập phân.",
      );
    if (payment && (!Number.isSafeInteger(payment.feeMinor) || payment.feeMinor < 0))
      return setError(
        currency === "VND"
          ? "Phí phải là số đồng nguyên, có thể bằng 0."
          : "Nhập phí USD từ 0, tối đa hai chữ số thập phân.",
      );
    if (payment && currency === "VND" && !ManualSaleRate.safeParse(payment.vndPerUsd).success)
      return setError("Nhập tỷ giá nguyên từ 1.000 đến 1.000.000 VND cho 1 USD.");
    const expiresAt =
      end && plan ? (end === originalDay ? current!.expiresAt : new Date(end + "T23:59:59.999").toISOString()) : null;
    if (expiresAt && Date.parse(expiresAt) <= Date.now()) return setError("Hãy gia hạn hoặc chọn không thời hạn.");
    const parsed = ManualGrant.safeParse({
      requestKey: crypto.randomUUID(),
      userId: target.user?.id ?? null,
      email: target.email,
      license: plan ? { plan, expiresAt, expectedUpdatedAt: current?.updatedAt ?? null } : null,
      payment,
      credits,
      note: field("note"),
    });
    if (!parsed.success) return setError(parsed.error.issues[0]?.message ?? "Kiểm tra lại thông tin.");
    const issue = current && renewalError(parsed.data, current);
    if (issue) return setError(issue);
    setError("");
    setDraft(parsed.data);
    form.closest('[role="dialog"]')?.scrollTo(0, 0);
  }

  async function submit(values: ManualGrant) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      const receipt = await request(GrantReceipt, "POST", base(app), values);
      setSaved(receipt);
      for (const queryKey of [licensesQuery(app).queryKey, ["manual-grants", app], ["studio", app], ["reports", app]])
        void client.invalidateQueries({ queryKey });
    } catch (e) {
      const unknown = !(e instanceof ApiRequestError) || e.status >= 500;
      setUncertain(unknown);
      setError(
        unknown
          ? "Chưa rõ kết quả. Thử lại với cùng mã yêu cầu hoặc kiểm tra lịch sử trước khi lập đơn mới."
          : e.message,
      );
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  if (saved) return <Result app={app} receipt={saved} />;
  return (
    <>
      <form
        hidden={!!draft}
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          prepare(e.currentTarget);
        }}
      >
        <Recipient target={target} reset={reset} />
        {sale && (
          <div className="grid gap-4 sm:grid-cols-2">
            <TextField name="channel" label="Kênh bán" defaultValue="Chuyển khoản" maxLength={80} required />
            <TextField name="reference" label="Mã đơn" placeholder="DH-1024" required maxLength={100} />
            <TextField
              name="price"
              label="Số tiền đã thu"
              inputMode="decimal"
              placeholder={currency === "VND" ? "250000" : "9.99"}
              required
            />
            <label className="space-y-2 text-sm font-medium leading-none">
              <span className="block">Tiền tệ</span>
              <NativeSelect className="w-full" value={currency} onChange={(e) => setCurrency(e.target.value)}>
                <option>VND</option>
                <option>USD</option>
              </NativeSelect>
            </label>
            <TextField
              key={currency}
              name="fee"
              label={`Phí giao dịch (${currency})`}
              inputMode={currency === "VND" ? "numeric" : "decimal"}
              hint="Nhập 0 nếu không mất phí."
              required
            />
            {currency === "VND" && <SaleRate app={app} />}
          </div>
        )}
        {mode !== "credit" && !target.pendingLicense && (
          <>
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="space-y-2 text-sm font-medium leading-none">
                <span className="block">Gói</span>
                <NativeSelect className="w-full" value={plan} onChange={(e) => setPlan(e.target.value)}>
                  {sale && <option value="">Chỉ cấp credit</option>}
                  <option value="pro">Pro</option>
                  <option value="trial">Dùng thử</option>
                </NativeSelect>
              </label>
              {plan && (
                <TextField
                  type="date"
                  name="end"
                  label="Hết hạn"
                  min={today}
                  value={end}
                  onChange={(e) => setEnd(e.target.value)}
                />
              )}
            </div>
            {plan && (
              <div className="space-y-2">
                <div className="flex flex-wrap gap-2">
                  {[30, 365].map((n) => (
                    <Button key={n} type="button" size="sm" variant="outline" onClick={() => setEnd(extendDay(end, n))}>
                      +{n} ngày
                    </Button>
                  ))}
                  <Button type="button" size="sm" variant={end ? "outline" : "secondary"} onClick={() => setEnd("")}>
                    Không thời hạn
                  </Button>
                </div>
                <p className="text-[13px] text-muted-foreground">
                  {end ? "Hết ngày đã chọn theo giờ địa phương." : "License có hiệu lực không thời hạn."}
                  {plan === "pro"
                    ? " Pro cấp tay không tự gia hạn hoặc cộng credit. Nhập số credit cần cấp riêng."
                    : " Quà dùng thử phụ thuộc cấu hình Trial của ứng dụng."}
                </p>
              </div>
            )}
          </>
        )}
        {review && (
          <TextField
            name="credits"
            onChange={(e) => setAmount(e.target.valueAsNumber)}
            type="number"
            step={1}
            min={plan ? 0 : 1}
            max={10000000}
            required={!plan}
            label="Credit cấp thêm"
            placeholder={plan ? "0" : "Nhập số credit"}
            hint="Dùng được cả trên Free và Trial. Tối đa 10.000.000 mỗi lần."
          />
        )}
        {view && review && <CreditHint app={app} amount={amount} />}
        {(!target.pendingLicense || review) && (
          <>
            <TextField
              name="note"
              label="Ghi chú nội bộ"
              placeholder={
                sale ? "Không bắt buộc" : mode === "license" ? "Cần ghi lý do nếu cấp thêm credit" : "Lý do cấp credit"
              }
              maxLength={500}
              required={!sale && !plan}
            />
            {!draft && error && (
              <p role="alert" className="text-destructive">
                {error}
              </p>
            )}
            <div className="flex flex-wrap justify-between gap-3 border-t pt-4">
              {mode === "license" && current && <RevokeLicense app={app} license={current} onRevoked={reset} />}
              <Button type="submit" className="ml-auto">
                Kiểm tra trước khi cấp
              </Button>
            </div>
          </>
        )}
      </form>
      {draft && (
        <div className="space-y-5">
          <GrantSummary value={draft} />
          <p className="text-sm text-muted-foreground">
            {!target.user
              ? "Đơn chờ xác minh email. Hạn license tính theo ngày đã chọn."
              : draft.license && current
                ? "License này sẽ thay thế license cấp tay hiện tại và có hiệu lực ngay."
                : "Quyền lợi có hiệu lực ngay trên tài khoản này."}
            {sale && " Chỉ ghi nhận tiền đã thu, không thu thêm qua cổng thanh toán."}
            {draft.license?.plan === "pro" && !draft.credits && " Đơn này không cộng thêm credit."}
          </p>
          {error && (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          )}
          <div className="flex flex-wrap justify-end gap-2 border-t pt-4">
            <Button
              variant="outline"
              disabled={busy || uncertain}
              onClick={() => {
                setDraft(undefined);
                setError("");
              }}
            >
              Sửa lại
            </Button>
            <Button disabled={busy} onClick={() => void submit(draft)}>
              {busy ? "Đang cấp…" : uncertain ? "Thử lại cùng mã" : "Xác nhận cấp"}
            </Button>
          </div>
        </div>
      )}
    </>
  );
}

function Result({ app, receipt }: { app: string; receipt: GrantReceipt }) {
  const received = !!receipt.receivedAt;
  const q = useQuery({
    queryKey: ["grant-result", app, receipt.requestKey],
    queryFn: () => request(GrantTarget, "POST", base(app) + "/lookup", { email: receipt.email }),
    enabled: received,
    gcTime: 0,
    retry: false,
  });
  const access = q.data?.access;
  return (
    <>
      <p className="flex items-center gap-2 font-medium" role="status">
        <BadgeCheck className="size-5 text-accent-foreground" />
        {received ? "Đã cấp thành công" : receipt.cancelledAt ? "Đơn đã hủy" : "Đã ghi nhận, chờ xác minh email"}
      </p>
      <GrantSummary value={receipt} />
      {access && (
        <p className="text-sm">
          Ví hiện có {formatNumber(access.availableCredits)} credit khả dụng.
          {!access.enabled && " Dịch vụ tạo ảnh, video và âm thanh chưa khả dụng cho tài khoản này."}
        </p>
      )}
      {received && (
        <p className="text-sm text-muted-foreground">
          Trong app, chọn Settings → Plans &amp; credits → Refresh để cập nhật.
        </p>
      )}
      <div className="flex justify-end">
        <Dialog.Close asChild>
          <Button>Xong</Button>
        </Dialog.Close>
      </div>
    </>
  );
}
