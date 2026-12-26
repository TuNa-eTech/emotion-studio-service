import { AdminLedgerPage, type AdminCreditEntry, type CreditSource } from "@app-hub/contracts";
import { useContext, useState } from "react";
import { Button } from "@/components/ui/button";
import { Section } from "@/components/page";
import { formatDate } from "@/lib/format";
import { Facts, Result, Studio, row, useRead } from "./shared";

const types = {
  grant: "Cấp credit",
  hold: "Giữ",
  settle: "Quyết toán",
  expire: "Hết hạn",
  adjustment: "Điều chỉnh",
  reversal: "Thu hồi",
};
const sources = { manual: "Cấp tay", trial: "Trial", pro: "Pro", topup: "Nạp thêm" };

function Lot({
  lot,
  source,
  expiresAt,
}: {
  lot: NonNullable<AdminCreditEntry["lot"]>;
  source?: CreditSource | null;
  expiresAt?: string | null;
}) {
  return (
    <div className="space-y-2">
      <h4 className="font-medium">
        {source ? sources[source] : "Lô credit"} / {lot.id}
      </h4>
      <Facts
        items={{
          "Tình trạng hiện tại": lot.frozen ? "Đóng băng" : "Không đóng băng",
          "Ngày hết hạn": expiresAt ? formatDate(expiresAt) : "Không thời hạn",
          "Ban đầu": lot.amount,
          "Còn lại": lot.remaining,
          "Đang giữ": lot.held,
          "Đã dùng": lot.spent,
          "Hết hạn": lot.expired,
          "Thu hồi": lot.reversed,
        }}
      />
    </div>
  );
}
export function Ledger({ user }: { user: string }) {
  const { app } = useContext(Studio);
  const [cursors, set] = useState<string[]>([]);
  const before = cursors.at(-1);
  const q = useRead(
    app,
    "users/" + encodeURIComponent(user) + "/entries?limit=20" + (before ? "&before=" + encodeURIComponent(before) : ""),
    AdminLedgerPage,
  );
  return (
    <Section title="Sổ credit">
      <Result query={q}>
        {(page) => (
          <>
            {!page.items.length && <p>Chưa có bút toán trong trang này.</p>}
            {page.items.map((e) => (
              <details className="space-y-3 border-t" key={e.id}>
                <summary>
                  {formatDate(e.createdAt)} / {types[e.kind]} / {e.amount > 0 ? "+" : ""}
                  {e.amount.toLocaleString("vi-VN")} credit
                </summary>
                <Facts
                  items={{
                    "Mã bút toán": e.id,
                    "Số dư sau giao dịch": e.balanceAfter,
                    "Mã tác vụ": e.jobId ?? "Không có",
                  }}
                />
                {e.note && <p>{e.note}</p>}
                {e.lot && <Lot lot={e.lot} source={e.source} expiresAt={e.expiresAt} />}
                {e.allocations?.map((a) => (
                  <div className="space-y-3 border-l-2 pl-3" key={a.lot.id}>
                    <Facts items={{ "Giữ cho tác vụ": a.held, "Thu ban đầu": a.charged, "Hoàn sau thu": a.adjusted }} />
                    <Lot lot={a.lot} source={a.source} expiresAt={a.expiresAt} />
                  </div>
                ))}
              </details>
            ))}
            <div className={row}>
              <Button variant="outline" disabled={!cursors.length} onClick={() => set(cursors.slice(0, -1))}>
                Mới hơn
              </Button>
              <span>Trang {cursors.length + 1}</span>
              <Button variant="outline" disabled={!page.next} onClick={() => page.next && set([...cursors, page.next])}>
                Cũ hơn
              </Button>
            </div>
          </>
        )}
      </Result>
    </Section>
  );
}
