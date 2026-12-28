import { type Connection, ConnectionCheck, providerInfo, StudioAuditEntry, type StudioCatalog } from "@app-hub/contracts";
import { Link } from "@tanstack/react-router";
import { useContext, useState } from "react";
import { z } from "zod";
import { Section, Status } from "@/components/page";
import { Button } from "@/components/ui/button";
import { request } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { AddConnection, EditConnection, type Change } from "./connection-form";
import { operations, useCatalog, useConnections } from "./setup";
import { base, Result, row, Studio, useAction, useRead } from "./shared";

type Used = StudioCatalog["models"];
function CheckResult({ check, item, used }: { check: ConnectionCheck; item: Connection; used: Used }) {
  const code = check.httpStatus ? " (HTTP " + check.httpStatus + ")" : "";
  if (check.status !== "ok") {
    const text = {
      denied: "Nhà cung cấp từ chối khóa" + code + ". Thay khóa hoặc kiểm tra tài khoản.",
      unlisted: check.httpStatus
        ? "URL có trả lời nhưng không có danh sách model" +
          code +
          ". Kiểm tra lại phần cuối URL, thường là /v1. Chưa xác nhận được khóa."
        : item.provider === "simulated"
          ? "Kết nối mô phỏng sẵn sàng."
          : "Máy chủ đọc được khóa. " +
            providerInfo[item.provider].name +
            " chưa có phép kiểm tra miễn phí, nên chưa xác nhận khóa với nhà cung cấp.",
      failed: "Không nhận được phản hồi hợp lệ từ URL này" + code + ".",
    }[check.status];
    return <p role="status">{text}</p>;
  }
  const missing = [...new Set(used.map((m) => m.model))].filter((m) => !check.models.includes(m));
  return (
    <div role="status" className="space-y-2">
      <p>URL và khóa dùng được. Tài khoản này có {check.models.length} model.</p>
      {missing.length > 0 && (
        <p className="text-destructive">Không thấy trong danh sách: {missing.join(", ")}. Kiểm tra lại tên model.</p>
      )}
      {check.models.length > 0 && (
        <details>
          <summary>Xem danh sách model</summary>
          <p className="max-h-60 overflow-auto font-mono text-sm leading-relaxed">{check.models.join(", ")}</p>
        </details>
      )}
    </div>
  );
}

function Item({ item, used, write }: { item: Connection; used: Used; write: boolean }) {
  const { app, roles } = useContext(Studio);
  const { run, busy, feedback } = useAction();
  const [change, edit] = useState<Change | null>(null);
  const [check, show] = useState<ConnectionCheck>();
  const toggle = (next: Change) => edit(change === next ? null : next);
  return (
    <article className="space-y-4 border-t pt-5 first:border-t-0 first:pt-0" aria-label={item.label}>
      <div className={row}>
        <h3 className="font-semibold">{item.label}</h3>
        <Status active={item.enabled}>{item.enabled ? "Đang bật" : "Đã tắt"}</Status>
      </div>
      <dl className="grid gap-x-4 gap-y-2 sm:grid-cols-[10rem_minmax(0,1fr)]">
        <dt className="text-muted-foreground">Nhà cung cấp</dt>
        <dd>{providerInfo[item.provider].name}</dd>
        <dt className="text-muted-foreground">URL API</dt>
        <dd className={item.baseUrl ? "font-mono text-sm leading-6" : ""}>{item.baseUrl ?? "Không gọi mạng"}</dd>
        {item.fingerprint && (
          <>
            <dt className="text-muted-foreground">Khóa API</dt>
            <dd>
              Đã lưu <span className="text-muted-foreground">(mã nhận dạng {item.fingerprint})</span>
            </dd>
          </>
        )}
        <dt className="text-muted-foreground">Dùng cho</dt>
        <dd>
          {used.length ? (
            <ul className="space-y-1">
              {used.map((m, i) => (
                <li key={i}>
                  {operations[m.capability]}: <span className="font-mono text-sm">{m.model || "chưa đặt tên"}</span>
                  {!m.enabled && " (tắt)"}
                </li>
              ))}
            </ul>
          ) : (
            "Chưa có model nào"
          )}
        </dd>
        <dt className="text-muted-foreground">Cập nhật</dt>
        <dd>{formatDate(item.changedAt)}</dd>
      </dl>
      <div className={row}>
        {roles.includes("edit") && item.enabled && (
          <Button asChild size="sm">
            <Link to="/apps/$app/ai" params={{ app }} search={{ tab: "catalog", connection: item.id }}>
              Thêm model
            </Link>
          </Button>
        )}
        {write && (
          <>
            <Button
              size="sm"
              variant="outline"
              disabled={busy || !item.enabled}
              onClick={() =>
                void run(async () =>
                  show(await request(ConnectionCheck, "POST", base(app) + "connections/" + item.id + "/models")),
                )
              }
            >
              Kiểm tra kết nối
            </Button>
            <Button size="sm" variant="ghost" aria-expanded={change === "rename"} onClick={() => toggle("rename")}>
              Đổi tên
            </Button>
            {item.provider !== "simulated" && (
              <Button size="sm" variant="ghost" aria-expanded={change === "rotate"} onClick={() => toggle("rotate")}>
                Thay khóa
              </Button>
            )}
            <Button size="sm" variant="ghost" aria-expanded={change === "toggle"} onClick={() => toggle("toggle")}>
              {item.enabled ? "Tắt" : "Bật"}
            </Button>
          </>
        )}
        {feedback}
      </div>
      {check && !busy && <CheckResult check={check} item={item} used={used} />}
      {change && <EditConnection key={change} item={item} change={change} close={() => edit(null)} />}
    </article>
  );
}

export function Connections() {
  const { app, roles } = useContext(Studio);
  const query = useConnections(app);
  const settings = useCatalog(app).data?.settings;
  const models = settings?.scope === "catalog" ? settings.value.models : [];
  const write = roles.includes("secrets");
  const [adding, add] = useState(false);
  return (
    <Result query={query}>
      {(list) => (
        <>
          {list.length > 0 && (
            <Section title="Kết nối đang có">
              {[...list]
                .sort((a, b) => Number(b.enabled) - Number(a.enabled))
                .map((c) => (
                  <Item
                    key={c.id + c.revision}
                    item={c}
                    write={write}
                    used={models.filter((m) => m.providerAccountId === c.id)}
                  />
                ))}
            </Section>
          )}
          {!write ? (
            <p>Chỉ người quản lý khóa mới có thể thêm hoặc sửa kết nối.</p>
          ) : adding || !list.length ? (
            <Section title={list.length ? "Thêm kết nối" : "Tạo kết nối đầu tiên"}>
              <AddConnection done={() => add(false)} cancel={list.length ? () => add(false) : undefined} />
            </Section>
          ) : (
            <Button variant="outline" onClick={() => add(true)}>
              Thêm kết nối
            </Button>
          )}
        </>
      )}
    </Result>
  );
}
const actions: Record<string, string> = {
  "agent.test": "Chạy thử Emotion",
  "agent.result": "Kết quả chạy thử Emotion",
  "connection.create": "Tạo kết nối",
  "connection.rename": "Đổi tên kết nối",
  "connection.rotate": "Thay khóa",
  "model.approve": "Duyệt model",
  "model.revoke": "Thu hồi duyệt model",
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
