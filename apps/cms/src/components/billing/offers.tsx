import {
  BillingOffer,
  CreateOffer,
  OfferCheck,
  PolarProduct,
  PublishOffer,
  UpdateOffer,
  type OfferValues,
} from "@app-hub/contracts";
import { useContext, useState } from "react";
import { Context, Loading, useBilling, Action, grid, block, field, money, number, date } from "./shared";

const labels = { draft: "Bản nháp", published: "Đang áp dụng", retired: "Đã thay thế" };
const amounts = {
  proPriceCents: "Pro mỗi tháng (USD)",
  proCredits: "Credit mỗi tháng",
  creditsPerUsd: "Credit mỗi USD",
  minTopUpUsd: "Nạp tối thiểu (USD)",
  maxTopUpUsd: "Nạp tối đa (USD)",
  feeEstimateBps: "Phí dự kiến (%)",
  feeEstimateFixedCents: "Phí cố định (USD)",
};
const scaled = new Set(["proPriceCents", "feeEstimateBps", "feeEstimateFixedCents"]);
function read(data: FormData) {
  return {
    ...Object.fromEntries(
      Object.keys(amounts).map((k) => [k, Math.round(Number(data.get(k)) * (scaled.has(k) ? 100 : 1))]),
    ),
    proProductId: data.get("proProductId") || null,
    topUpProductId: data.get("topUpProductId") || null,
  };
}
type VersionProps = { offer: BillingOffer; connected: boolean };
function Editor({ offer: o, connected }: VersionProps) {
  const editable = o.status === "draft" && o.unbound === !connected;
  const [copy, setCopy] = useState(false);
  const [selected, setSelected] = useState(o.values);
  const query = useBilling(PolarProduct.array(), "polar-products", connected);
  const draft = editable && !copy;
  return (
    <Action
      primary
      schema={BillingOffer}
      method={draft ? "PATCH" : "POST"}
      path={draft ? "offers/" + o.id : "offers"}
      label={draft ? "Lưu bản nháp" : "Tạo bản nháp"}
      body={(data, reason) =>
        draft
          ? UpdateOffer.parse({ revision: o.revision, values: read(data), reason })
          : CreateOffer.parse({ values: read(data), reason })
      }
      result={(v) => "Đã lưu v" + v.version}
    >
      {editable && (
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={copy} onChange={(e) => setCopy(e.target.checked)} />
          Lưu thành phiên bản mới
        </label>
      )}
      {connected && !query.data && <Loading query={query} />}
      <div className={grid}>
        {connected &&
          (["proProductId", "topUpProductId"] as const).map((k) => (
            <label key={k}>
              {k === "proProductId" ? "Polar / Pro theo tháng" : "Polar / Nạp một lần"}
              <select
                className={field}
                name={k}
                required={o.unbound}
                value={selected[k] ?? ""}
                onChange={(e) => setSelected({ ...selected, [k]: e.target.value || null })}
              >
                <option value="">Chưa liên kết</option>
                {selected[k] && !query.data?.some((p) => p.id === selected[k]) && (
                  <option key={selected[k]} value={selected[k]}>
                    {selected[k]}
                  </option>
                )}
                {query.data?.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} / {p.interval ?? "một lần"} / {money(p.unitCents)} / {p.id}
                  </option>
                ))}
              </select>
            </label>
          ))}
        {Object.entries(amounts).map(([k, label]) => (
          <label key={k}>
            {label}
            <input
              className={field}
              type="number"
              name={k}
              required
              min={k.startsWith("fee") ? 0 : k === "proPriceCents" ? 0.5 : 1}
              step={scaled.has(k) ? 0.01 : 1}
              defaultValue={(o.values[k as keyof OfferValues] as number) / (scaled.has(k) ? 100 : 1)}
            />
          </label>
        ))}
      </div>
    </Action>
  );
}
function Version({ offer: o, connected }: VersionProps) {
  const { edit, publish } = useContext(Context);
  const v = o.values;
  return (
    <details className={block} open={o.status === "draft"}>
      <summary className="cursor-pointer font-semibold">
        v{o.version} / {labels[o.status]}, {money(v.proPriceCents)} mỗi tháng, {number(v.proCredits)} credit
      </summary>
      <p>
        Nạp {v.minTopUpUsd} đến {v.maxTopUpUsd} USD, {number(v.creditsPerUsd)} credit/USD. Phí dự kiến{" "}
        {v.feeEstimateBps / 100}% + {money(v.feeEstimateFixedCents)}.
      </p>
      {o.unbound ? (
        <p>Chưa liên kết tổ chức Polar.</p>
      ) : (
        <p>
          Pro: {v.proProductId ?? "Chưa chọn"}
          <br />
          Nạp: {v.topUpProductId ?? "Chưa chọn"}
        </p>
      )}
      <p className="text-muted-foreground">
        Lần sửa {o.revision} bởi {o.updatedBy}: {o.reason}{" "}
        {o.publishedAt && " / Công bố bởi " + o.publishedBy + " lúc " + date(o.publishedAt)}
      </p>
      {edit && (connected || o.unbound) && (
        <details className="space-y-3">
          <summary className="cursor-pointer underline">
            {o.unbound
              ? connected
                ? "Sao chép và chọn sản phẩm Polar"
                : "Sửa bản nháp"
              : o.status === "draft"
                ? "Sửa giá và sản phẩm"
                : "Sao chép thành bản nháp"}
          </summary>
          <Editor offer={o} connected={connected} />
        </details>
      )}
      {connected && !o.unbound && (
        <Action
          schema={OfferCheck}
          path={"offers/" + o.id + "/check"}
          plain
          label="Đối chiếu bản đã lưu với Polar"
          result={(r) => (
            <div className="space-y-3">
              <p>
                {date(r.checkedAt)} / {r.ok ? "Khớp với Polar" : "Chưa khớp"}
              </p>
              {r.problems.map((p) => (
                <p key={p.field + p.message}>
                  {p.field}: {p.message}
                </p>
              ))}
              {publish && r.ok && o.status !== "published" && <Publish offer={o} />}
            </div>
          )}
        />
      )}
    </details>
  );
}
function Publish({ offer: o }: { offer: BillingOffer }) {
  return (
    <Action
      primary
      path={"offers/" + o.id + "/publish"}
      schema={BillingOffer}
      label={(o.status === "retired" ? "Khôi phục v" : "Công bố v") + o.version}
      body={(_, reason) => PublishOffer.parse({ revision: o.revision, reason })}
    />
  );
}
export function Offers({ connected }: { connected: boolean }) {
  const { edit } = useContext(Context);
  const query = useBilling(BillingOffer.array(), "offers");
  if (!query.data || query.isError) return <Loading query={query} />;
  return (
    <div className="space-y-4">
      <h2 className="text-lg font-semibold">Bảng giá USD</h2>
      <p>
        {connected
          ? "Đối chiếu bản đã lưu trước khi công bố hoặc khôi phục. Giá mới chỉ áp dụng cho phiên mới."
          : "Polar chưa kết nối. Bạn có thể lưu giá và lượng credit ở đây. Bản nháp chưa hiện với khách hàng. Khi đã cấu hình tổ chức và khóa API, hãy sao chép bản nháp, chọn sản phẩm rồi đối chiếu trước khi công bố."}
      </p>
      {!query.data.length && (
        <>
          <p>Chưa có bảng giá.</p>
          {edit && <Action plain schema={BillingOffer.array()} label="Tạo bản nháp mặc định" path="offers/init" />}
        </>
      )}
      {query.data.map((o) => (
        <Version connected={connected} key={o.id + ":" + o.revision + o.status} offer={o} />
      ))}
    </div>
  );
}
