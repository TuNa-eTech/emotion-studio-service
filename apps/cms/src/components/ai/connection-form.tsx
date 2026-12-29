import {
  ChangeConnection,
  Connection,
  NewConnection,
  providerInfo,
  providerUrl,
  type StudioProvider,
} from "@app-hub/contracts";
import { useContext, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { request } from "@/lib/api";
import { base, Cards, Field, grid, Reason, row, Studio, useAction } from "./shared";

function Secret({ title }: { title: string }) {
  return (
    <Field title={title}>
      <Input
        type="password"
        name="secret"
        required
        minLength={8}
        maxLength={4096}
        autoComplete="new-password"
        spellCheck={false}
      />
    </Field>
  );
}

const notes: Record<StudioProvider, string> = {
  vilao: "AI viết code / Chat, ảnh, video và lời đọc",
  runway: "Tạo, sửa và nối video",
  custom: "AI viết code / Chat và media. Tự nhập URL và tên model.",
  simulated: "Không gọi mạng, chỉ có khi chạy local",
};
const choices = (["vilao", "runway", "custom", ...(import.meta.env.DEV ? (["simulated"] as const) : [])] as const).map(
  (value) => ({ value, name: providerInfo[value].name, note: notes[value] }),
);

function Url({ value, set }: { value: string; set: (v: string) => void }) {
  const hint = useId();
  const wrong = value.trim() !== "" && !providerUrl(value);
  return (
    <div className="space-y-2">
      <Field title="URL API">
        <Input
          type="text"
          inputMode="url"
          required
          maxLength={300}
          autoComplete="off"
          spellCheck={false}
          placeholder="https://api.example.com/v1"
          value={value}
          aria-describedby={hint}
          aria-invalid={wrong}
          onChange={(e) => set(e.target.value)}
        />
      </Field>
      <p id={hint} className={"text-sm " + (wrong ? "text-destructive" : "text-muted-foreground")}>
        {wrong
          ? "Nhập địa chỉ gốc bắt đầu bằng https, không kèm cổng, tham số hay đường dẫn như /images/generations."
          : "Địa chỉ gốc, thường kết thúc bằng /v1. Khóa API sẽ được gửi tới đây."}
      </p>
    </div>
  );
}

export function AddConnection({ done, cancel }: { done: () => void; cancel?: () => void }) {
  const { app } = useContext(Studio);
  const { run, busy, feedback } = useAction();
  const [provider, choose] = useState<StudioProvider>(import.meta.env.DEV ? "simulated" : "vilao");
  const [url, setUrl] = useState("");
  const fixed = providerInfo[provider].baseUrl;
  return (
    <form
      autoComplete="off"
      className="space-y-5"
      onSubmit={(e) => {
        e.preventDefault();
        const form = e.currentTarget;
        const baseUrl = provider === "custom" ? providerUrl(url) : undefined;
        if (baseUrl === null) return;
        void run(
          async () => {
            const data = new FormData(form);
            const reason = String(data.get("reason"));
            const label = String(data.get("label"));
            const secret = provider === "simulated" ? undefined : String(data.get("secret")).trim();
            if (secret) (form.elements.namedItem("secret") as HTMLInputElement).value = "";
            if (secret && [reason, label, url].some((s) => s.includes(secret))) throw Error();
            await request(
              Connection,
              "POST",
              base(app) + "connections",
              NewConnection.parse({ provider, label, baseUrl, secret, reason }),
            );
            form.reset();
            setUrl("");
            done();
          },
          "Đã tạo kết nối",
          "Tạo kết nối " + providerInfo[provider].name + (baseUrl ? " tới " + baseUrl : "") + "?",
          true,
        );
      }}
    >
      <fieldset disabled={busy} className="min-w-0 space-y-5">
        <Cards title="Nhà cung cấp" value={provider} set={choose} options={choices} />
        <div className={grid}>
          {provider === "custom" ? (
            <Url value={url} set={setUrl} />
          ) : (
            fixed && (
              <div className="space-y-2">
                <span className="block font-medium">URL API</span>
                <p className="flex min-h-10 items-center rounded-lg bg-muted px-3 font-mono text-sm">{fixed}</p>
                <p className="text-sm text-muted-foreground">Đã điền sẵn, không cần nhập.</p>
              </div>
            )
          )}
          {provider !== "simulated" && <Secret key={provider} title="Khóa API" />}
          <Field title="Tên gợi nhớ">
            <Input name="label" required maxLength={80} placeholder="Ví dụ: ViLao tài khoản chính" />
          </Field>
          <Reason />
        </div>
      </fieldset>
      <div className={row}>
        <Button disabled={busy || (provider === "custom" && !providerUrl(url))}>Tạo kết nối</Button>
        {cancel && (
          <Button type="button" variant="ghost" onClick={cancel}>
            Hủy
          </Button>
        )}
        {feedback}
      </div>
    </form>
  );
}

export type Change = "rename" | "rotate" | "toggle";
export function EditConnection({ item, change, close }: { item: Connection; change: Change; close: () => void }) {
  const { app } = useContext(Studio);
  const { run, busy, feedback } = useAction();
  const action =
    change === "rename"
      ? "Lưu tên mới"
      : change === "rotate"
        ? "Lưu khóa mới"
        : item.enabled
          ? "Tắt kết nối"
          : "Bật kết nối";
  return (
    <form
      autoComplete="off"
      className="space-y-4 rounded-lg bg-muted p-4"
      onSubmit={(e) => {
        e.preventDefault();
        const form = e.currentTarget;
        void run(
          async () => {
            const data = new FormData(form);
            const reason = String(data.get("reason"));
            const secret = change === "rotate" ? String(data.get("secret")).trim() : undefined;
            if (secret) (form.elements.namedItem("secret") as HTMLInputElement).value = "";
            if (secret && reason.includes(secret)) throw Error();
            await request(
              Connection,
              "PATCH",
              base(app) + "connections/" + item.id,
              ChangeConnection.parse({
                reason,
                revision: item.revision,
                ...(change === "rename" && { label: data.get("label") }),
                ...(change === "toggle" && { enabled: !item.enabled }),
                ...(secret && { secret }),
              }),
            );
            close();
          },
          "Đã cập nhật kết nối",
          change === "rename" ? "" : action + " cho " + item.label + " ngay?",
          true,
        );
      }}
    >
      {change === "toggle" && item.enabled && (
        <p>Tắt kết nối sẽ dừng mọi model đang dùng nó. Việc đang chạy cần được đối soát trong tab Tác vụ.</p>
      )}
      <fieldset disabled={busy} className={grid}>
        {change === "rename" && (
          <Field title="Tên mới">
            <Input name="label" required maxLength={80} defaultValue={item.label} />
          </Field>
        )}
        {change === "rotate" && <Secret title="Khóa API mới" />}
        <Reason />
      </fieldset>
      <div className={row}>
        <Button disabled={busy}>{action}</Button>
        <Button type="button" variant="ghost" onClick={close}>
          Hủy
        </Button>
        {feedback}
      </div>
    </form>
  );
}
