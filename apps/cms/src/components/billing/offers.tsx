import {
  BillingOffer,
  CreateOffer,
  OfferCheck,
  BillingProduct,
  PublishOffer,
  SetOfferLink,
  UpdateOffer,
  type BillingProviderCard,
  type OfferValues,
} from "@app-hub/contracts";
import { useContext, useState } from "react";
import { canCall } from "./providers";
import { Context, Loading, useBilling, Action, grid, block, field, money, number, date } from "./shared";

const labels = { draft: "Bản nháp", published: "Đang áp dụng", retired: "Đã thay thế" };
const amounts = {
  proPriceCents: "Pro mỗi tháng (USD)",
  proCredits: "Credit mỗi tháng",
  creditsPerUsd: "Credit mỗi USD",
  minTopUpUsd: "Nạp tối thiểu (USD)",
  maxTopUpUsd: "Nạp tối đa (USD)",
  feeEstimateBps: "Phí Polar dự kiến (%)",
  feeEstimateFixedCents: "Phí Polar cố định (USD)",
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
type VersionProps = { offer: BillingOffer; cards: BillingProviderCard[] };
/** Sản phẩm Polar nằm ngay trong bản giá, nên biểu mẫu cần biết Polar có dùng được không. */
const polarOf = (cards: BillingProviderCard[]) => cards.find(({ id }) => id === "polar");
function useConnected(cards: BillingProviderCard[]) {
  const polar = polarOf(cards);
  return !!polar && canCall(polar);
}
function ProductSelect({
  label,
  name,
  value,
  onChange,
  products,
  required,
}: {
  label: string;
  name: string;
  value: string | null;
  onChange: (value: string | null) => void;
  products: BillingProduct[] | undefined;
  required: boolean;
}) {
  return (
    <label>
      {label}
      <select className={field} name={name} required={required} value={value ?? ""} onChange={(e) => onChange(e.target.value || null)}>
        <option value="">Chưa liên kết</option>
        {value && !products?.some((p) => p.id === value) && <option value={value}>{value}</option>}
        {products?.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name} / {p.interval ?? "một lần"} / {money(p.unitCents)} / {p.id}
          </option>
        ))}
      </select>
    </label>
  );
}
function Editor({ offer: o, cards }: VersionProps) {
  const connected = useConnected(cards);
  const editable = o.status === "draft" && o.unbound === !connected;
  const [copy, setCopy] = useState(false);
  const [selected, setSelected] = useState(o.values);
  const query = useBilling(BillingProduct.array(), "providers/polar/products", connected);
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
            <ProductSelect
              key={k}
              name={k}
              label={k === "proProductId" ? "Polar / Pro theo tháng" : "Polar / Nạp một lần"}
              // Bán bằng cổng khác thì không bắt buộc có sản phẩm Polar.
              required={o.unbound && !!polarOf(cards)?.selected}
              value={selected[k]}
              onChange={(value) => setSelected({ ...selected, [k]: value })}
              products={query.data}
            />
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
/** Sản phẩm của một cổng ngoài Polar cho một bản giá. Giá vẫn lấy từ bản giá. */
function Products({ offer: o, card }: { offer: BillingOffer; card: BillingProviderCard }) {
  const { publish } = useContext(Context);
  const link = o.links.find(({ provider }) => provider === card.id);
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState({ proProductId: link?.proProductId ?? null, topUpProductId: link?.topUpProductId ?? null });
  const query = useBilling(BillingProduct.array(), "providers/" + card.id + "/products", open);
  const path = "offers/" + o.id + "/providers/" + card.id;
  return (
    <div className="space-y-3">
      <p>
        {card.name} / Pro: {link?.proProductId ?? "Chưa chọn"} / Nạp: {link?.topUpProductId ?? "Chưa chọn"}
        {link && (
          <>
            <br />
            Phí dự kiến {link.feeEstimateBps / 100}% + {money(link.feeEstimateFixedCents)}.{" "}
            {link.checkedAt ? "Khớp lúc " + date(link.checkedAt) + "." : "Chưa đối chiếu."}
          </>
        )}
      </p>
      {publish && canCall(card) && (
        <>
          {!link && <Action path={path + "/products"} schema={BillingOffer} label={"Tạo sản phẩm " + card.name} />}
          <details className="space-y-3" onToggle={(e) => setOpen(e.currentTarget.open)}>
            <summary className="cursor-pointer underline">Chọn sản phẩm {card.name} có sẵn và sửa phí</summary>
            {open && !query.data ? (
              <Loading query={query} />
            ) : (
              <Action
                method="PUT"
                path={path}
                schema={BillingOffer}
                label={"Lưu sản phẩm " + card.name}
                body={(data, reason) =>
                  SetOfferLink.parse({
                    ...selected,
                    feeEstimateBps: Math.round(Number(data.get("linkFeeBps")) * 100),
                    feeEstimateFixedCents: Math.round(Number(data.get("linkFeeFixed")) * 100),
                    reason,
                  })
                }
              >
                <div className={grid}>
                  {(["proProductId", "topUpProductId"] as const).map((k) => (
                    <ProductSelect
                      key={k}
                      name={card.id + "-" + k}
                      label={card.name + (k === "proProductId" ? " / Pro theo tháng" : " / Nạp một lần")}
                      required
                      value={selected[k]}
                      onChange={(value) => setSelected({ ...selected, [k]: value })}
                      products={query.data}
                    />
                  ))}
                  <label>
                    Phí dự kiến (%)
                    <input className={field} type="number" name="linkFeeBps" required min={0} max={100} step={0.01} defaultValue={(link?.feeEstimateBps ?? 600) / 100} />
                  </label>
                  <label>
                    Phí cố định (USD)
                    <input className={field} type="number" name="linkFeeFixed" required min={0} max={100} step={0.01} defaultValue={(link?.feeEstimateFixedCents ?? 40) / 100} />
                  </label>
                </div>
              </Action>
            )}
          </details>
        </>
      )}
    </div>
  );
}
function Version({ offer: o, cards }: VersionProps) {
  const { edit, publish } = useContext(Context);
  const connected = useConnected(cards);
  const selling = cards.find(({ selected }) => selected);
  const others = cards.filter(({ id }) => id !== "polar");
  const linked = (id: string) => (id === "polar" ? !o.unbound : o.links.some(({ provider }) => provider === id));
  const v = o.values;
  return (
    <details className={block} open={o.status === "draft"}>
      <summary className="cursor-pointer font-semibold">
        v{o.version} / {labels[o.status]}, {money(v.proPriceCents)} mỗi tháng, {number(v.proCredits)} credit
      </summary>
      <p>
        Nạp {v.minTopUpUsd} đến {v.maxTopUpUsd} USD, {number(v.creditsPerUsd)} credit/USD. Phí Polar dự kiến{" "}
        {v.feeEstimateBps / 100}% + {money(v.feeEstimateFixedCents)}.
      </p>
      {o.unbound ? (
        <p>Chưa liên kết tổ chức Polar.</p>
      ) : (
        <p>
          Polar / Pro: {v.proProductId ?? "Chưa chọn"} / Nạp: {v.topUpProductId ?? "Chưa chọn"}
        </p>
      )}
      {others.map((card) => (
        <Products key={card.id + (o.links.find(({ provider }) => provider === card.id)?.proProductId ?? "")} offer={o} card={card} />
      ))}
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
          <Editor offer={o} cards={cards} />
        </details>
      )}
      {cards
        .filter((card) => canCall(card) && linked(card.id))
        .map((card) => (
          <Action
            key={card.id}
            schema={OfferCheck}
            path={"offers/" + o.id + "/check?provider=" + card.id}
            plain
            label={"Đối chiếu bản đã lưu với " + card.name}
            result={(r) => (
              <div className="space-y-3">
                <p>
                  {date(r.checkedAt)} / {r.ok ? "Khớp với " + card.name : "Chưa khớp"}
                </p>
                {r.problems.map((p) => (
                  <p key={p.field + p.message}>
                    {p.field}: {p.message}
                  </p>
                ))}
                {publish && r.ok && o.status !== "published" && card.id === selling?.id && <Publish offer={o} />}
              </div>
            )}
          />
        ))}
      {selling && o.status !== "published" && !linked(selling.id) && (
        <p>Cần chọn sản phẩm {selling.name} trước khi công bố, vì đây là cổng dùng để bán.</p>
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
export function Offers({ cards }: { cards: BillingProviderCard[] }) {
  const { edit } = useContext(Context);
  const connected = cards.some(canCall);
  const query = useBilling(BillingOffer.array(), "offers");
  if (!query.data || query.isError) return <Loading query={query} />;
  return (
    <div className="space-y-4">
      <h2 className="text-lg font-semibold">Bảng giá USD</h2>
      <p>
        {connected
          ? "Đối chiếu bản đã lưu trước khi công bố hoặc khôi phục. Giá mới chỉ áp dụng cho phiên mới."
          : "Chưa kết nối cổng thanh toán nào. Bạn có thể lưu giá và lượng credit ở đây; bản nháp chưa hiện với khách hàng. Kết nối cổng ở mục Cổng thanh toán, chọn sản phẩm rồi đối chiếu trước khi công bố."}
      </p>
      {!query.data.length && (
        <>
          <p>Chưa có bảng giá.</p>
          {edit && <Action plain schema={BillingOffer.array()} label="Tạo bản nháp mặc định" path="offers/init" />}
        </>
      )}
      {query.data.map((o) => (
        <Version cards={cards} key={o.id + ":" + o.revision + o.status} offer={o} />
      ))}
    </div>
  );
}
