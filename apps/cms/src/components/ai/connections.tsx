import { Connection, StudioAuditEntry, NewConnection, ChangeConnection, type StudioProvider } from "@app-hub/contracts";
import { useState, useContext } from "react";
import { z } from "zod";
import { Section, Status } from "@/components/page";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { request } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { base, Studio, useRead, Result, Field, Choice, Reason, grid, row, useAction } from "./shared";

const providers = { simulated: "Mô phỏng cục bộ", vilao: "ViLao", runway: "Runway" };
function Secret() {
  return (
    <Field title="Khóa API mới">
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
function Editor({ item }: { item?: Connection }) {
  const { app } = useContext(Studio);
  const [provider, set] = useState<StudioProvider>(item?.provider ?? (import.meta.env.DEV ? "simulated" : "vilao"));
  const [mode, change] = useState<"toggle" | "rotate">("toggle");
  const { busy, feedback, run } = useAction();
  const path = base(app) + "connections";
  const sensitive = provider !== "simulated" && (!item || mode === "rotate");
  const action = !item ? "Tạo kết nối" : mode === "rotate" ? "Thay khóa" : item.enabled ? "Tắt kết nối" : "Bật kết nối";
  return (
    <form
      autoComplete="off"
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        const form = e.currentTarget;
        void run(
          async () => {
            const data = new FormData(form);
            const reason = String(data.get("reason"));
            const secret = sensitive ? String(data.get("secret")).trim() : undefined;
            if (sensitive) (form.elements.namedItem("secret") as HTMLInputElement).value = "";
            if (secret && [reason, String(data.get("label"))].some((s) => s.includes(secret))) throw Error();
            if (item)
              await request(
                Connection,
                "PATCH",
                path + "/" + item.id,
                ChangeConnection.parse({
                  reason,
                  revision: item.revision,
                  ...(sensitive ? { secret } : { enabled: !item.enabled }),
                }),
              );
            else
              await request(
                Connection,
                "POST",
                path,
                NewConnection.parse({ provider, label: data.get("label"), secret, reason }),
              );
            form.reset();
          },
          "Đã cập nhật kết nối",
          action + " cho " + (item?.label ?? providers[provider]) + " ngay?",
          sensitive,
        );
      }}
    >
      <fieldset disabled={busy} className={grid}>
        {!item ? (
          <>
            <Choice
              title="Nhà cung cấp"
              value={provider}
              options={import.meta.env.DEV ? providers : { vilao: providers.vilao, runway: providers.runway }}
              set={set}
            />
            <Field title="Tên kết nối">
              <Input name="label" required maxLength={80} />
            </Field>
          </>
        ) : (
          provider !== "simulated" && (
            <Choice
              title="Thao tác"
              value={mode}
              set={change}
              options={{ toggle: item.enabled ? "Tắt kết nối" : "Bật kết nối", rotate: "Thay khóa" }}
            />
          )
        )}
        {sensitive && <Secret key={provider} />}
        <Reason />
      </fieldset>
      <div className={row}>
        <Button disabled={busy}>{action}</Button>
        {item && (
          <Button
            type="button"
            variant="outline"
            disabled={busy || !item.enabled}
            onClick={() =>
              void run(
                () => request(Connection, "POST", path + "/" + item.id + "/test"),
                "Kiểm tra nội bộ thành công. Chưa gọi nhà cung cấp.",
              )
            }
          >
            Kiểm tra nội bộ
          </Button>
        )}
        {feedback}
      </div>
    </form>
  );
}
export function Connections() {
  const { app, roles } = useContext(Studio);
  const query = useRead(app, "connections", z.array(Connection));
  const write = roles.includes("secrets");
  return (
    <>
      <Section title="Tài khoản dịch vụ">
        <p className="text-muted-foreground">
          Khóa chỉ nhập một lần. Kiểm tra nội bộ chỉ xác nhận máy chủ đọc được cấu hình.
        </p>
        <Result query={query}>
          {(list) =>
            list.length ? (
              list.map((c) => (
                <details className="border-t" key={c.id + c.revision}>
                  <summary>
                    <span className="mr-3">
                      {c.label} ({providers[c.provider]})
                    </span>
                    <Status active={c.enabled}>{c.enabled ? "Đang bật" : "Đã tắt"}</Status>
                  </summary>
                  <p>
                    {c.environment} / Bản {c.revision} / {formatDate(c.changedAt)}
                  </p>
                  <p className="mb-4">
                    {c.verification === "simulated" ? "Mô phỏng" : "Chưa xác minh với nhà cung cấp"}{" "}
                    {c.fingerprint && " •••• " + c.fingerprint.replace(/^•+/, "").slice(-6)}
                  </p>
                  {write && <Editor item={c} />}
                </details>
              ))
            ) : (
              <p>Chưa có kết nối cho ứng dụng này.</p>
            )
          }
        </Result>
      </Section>
      {write ? (
        <Section title="Thêm kết nối">
          <Editor />
        </Section>
      ) : (
        <p>Chỉ người quản lý khóa mới có thể thay đổi kết nối.</p>
      )}
    </>
  );
}
const actions: Record<string, string> = {
  "connection.create": "Tạo kết nối",
  "connection.rotate": "Thay khóa",
  "connection.enable": "Bật kết nối",
  "connection.disable": "Tắt kết nối",
  "job.recheck": "Tra cứu video",
  "job.resolve.unbilled": "Không tính phí",
  "job.resolve.billed_failure": "Thất bại có phí",
};
export function Audit() {
  const { app } = useContext(Studio);
  const q = useRead(app, "audit", z.array(StudioAuditEntry));
  return (
    <Section title="Nhật ký quản trị">
      <Result query={q}>
        {(list) =>
          list.length
            ? list.map((a) => (
                <div className="border-t pt-3" key={a.id}>
                  <strong>{actions[a.action] ?? (a.action.startsWith("adjust:") ? "Hoàn sau thu" : "Thao tác")}</strong>{" "}
                  ({a.action}) / {formatDate(a.createdAt)}
                  <p>
                    {a.actor} / {a.reason}
                  </p>
                  <p className="text-muted-foreground">{a.subject}</p>
                </div>
              ))
            : "Chưa ghi nhận thay đổi."
        }
      </Result>
    </Section>
  );
}
