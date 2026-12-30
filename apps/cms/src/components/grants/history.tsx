import { GrantHistory, GrantReceipt } from "@app-hub/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { ConfirmAction } from "@/components/actions";
import { Status } from "@/components/page";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { request } from "@/lib/api";
import { formatDate, formatNumber } from "@/lib/format";
import { PLAN_LABELS } from "@/lib/labels";
import { GrantSummary } from "./summary";
import { base, money } from "./values";

export function History({ app, review }: { app: string; review: boolean }) {
  const [search, setSearch] = useState("");
  const [pending, setPending] = useState(false);
  const [pages, setPages] = useState<string[]>([]);
  const before = pages.at(-1);
  const key = ["manual-grants", app];
  const client = useQueryClient();
  const q = useQuery({
    queryKey: [...key, search, pending, before],
    queryFn: () => request(GrantHistory, "POST", base(app) + "/history", { search, pending, before, includeFinance: true }),
    gcTime: 0,
    retry: false,
  });
  const cancel = useMutation({
    mutationFn: (id: string) => request(GrantReceipt, "POST", base(app) + "/" + id + "/cancel", {}),
    onSuccess: () => toast.success("Đã hủy đơn chờ"),
    onError: (error) => toast.error(error.message),
    onSettled: () => client.invalidateQueries({ queryKey: key }),
  });
  return (
    <section className="panel divide-y text-sm" aria-label="Lịch sử cấp">
      <form
        className="flex flex-wrap items-center gap-3 p-4"
        onSubmit={(e) => {
          e.preventDefault();
          const term = String(new FormData(e.currentTarget).get("term")).trim();
          if (term === search && !before) void q.refetch();
          setSearch(term);
          setPages([]);
        }}
      >
        <Input
          className="min-w-0 flex-1 basis-60 sm:max-w-sm"
          name="term"
          type="search"
          maxLength={320}
          placeholder="Email đầy đủ hoặc mã đơn"
          aria-label="Email đầy đủ hoặc mã đơn"
        />
        <Button variant="outline">Tra cứu</Button>
        <label className="flex cursor-pointer items-center gap-2 p-2">
          <input
            type="checkbox"
            checked={pending}
            onChange={(e) => {
              setPending(e.target.checked);
              setPages([]);
            }}
          />
          Chỉ đơn chờ nhận
        </label>
      </form>
      {q.isError ? (
        <p role="alert" className="p-5">
          {q.error.message}
        </p>
      ) : q.isPending ? (
        <p role="status" className="p-5">
          Đang tải…
        </p>
      ) : !q.data.items.length ? (
        <p className="p-5 text-muted-foreground">Không có lần cấp phù hợp.</p>
      ) : (
        q.data.items.map((item) => (
          <details className="group px-4 sm:px-5" key={item.requestKey}>
            <summary className="cursor-pointer py-4 focus-visible:outline-ring">
              <div className="inline-grid w-[calc(100%-1.5rem)] grid-cols-1 gap-2 align-middle sm:grid-cols-[1.4fr_1fr_auto] sm:items-center">
                <div className="min-w-0 wrap-anywhere">
                  <p className="font-medium">{item.email}</p>
                  <p className="mt-1 text-muted-foreground">{formatDate(item.createdAt)}</p>
                </div>
                <div className="min-w-0 wrap-anywhere">
                  <p>
                    {[
                      item.license && PLAN_LABELS[item.license.plan],
                      item.credits > 0 && "+" + formatNumber(item.credits) + " credit",
                    ]
                      .filter(Boolean)
                      .join(" / ")}
                  </p>
                  <p className="mt-1 text-muted-foreground">
                    {item.payment ? item.payment.reference + " / " + money(item.payment) : "Cấp thủ công"}
                  </p>
                </div>
                <Status active={!!item.receivedAt}>
                  {item.cancelledAt ? "Đã hủy" : item.receivedAt ? "Đã nhận" : "Chờ nhận"}
                </Status>
              </div>
            </summary>
            <div className="max-w-xl space-y-3 border-t py-4 wrap-anywhere">
              <GrantSummary value={item} />
              <p>Người cấp {item.actor}</p>
              {item.receivedAt && <p>Đã nhận lúc {formatDate(item.receivedAt)}</p>}
              {item.cancelledAt && (
                <p>
                  {item.cancelledBy} đã hủy lúc {formatDate(item.cancelledAt)}
                </p>
              )}
              {!item.receivedAt && !item.cancelledAt && review && (
                <ConfirmAction
                  title="Hủy cấp trước?"
                  description={item.email + " sẽ không nhận quyền lợi của lần cấp này. Thao tác này không hoàn tiền."}
                  label="Hủy đơn chờ"
                  disabled={cancel.isPending}
                  onConfirm={() => cancel.mutate(item.requestKey)}
                />
              )}
              <p className="text-xs text-muted-foreground">Mã yêu cầu {item.requestKey}</p>
            </div>
          </details>
        ))
      )}
      {(pages.length > 0 || q.data?.next) && (
        <div className="flex flex-wrap justify-end gap-2 p-4">
          <Button variant="outline" disabled={!pages.length} onClick={() => setPages(pages.slice(0, -1))}>
            Mới hơn
          </Button>
          <Button
            variant="outline"
            disabled={!q.data?.next}
            onClick={() => q.data?.next && setPages([...pages, q.data.next])}
          >
            Cũ hơn
          </Button>
        </div>
      )}
    </section>
  );
}
