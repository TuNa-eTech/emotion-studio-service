import {
  BillingOffer,
  BillingProviderCard,
  BillingProviderCheck,
  SetActiveProvider,
  SetProviderKey,
  type BillingProvider,
  type BillingProviderState,
  type BillingProviderStep,
} from "@app-hub/contracts";
import { useContext, useState, type ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Action, Context, Loading, block, date, field, grid, money, row, useBilling } from "./shared";

const states: Record<BillingProviderState, { label: string; variant: "default" | "secondary" | "destructive" | "outline" }> = {
  disconnected: { label: "Chưa kết nối", variant: "outline" },
  incomplete: { label: "Thiếu bước", variant: "destructive" },
  ready: { label: "Sẵn sàng", variant: "secondary" },
  active: { label: "Dùng để bán", variant: "default" },
  serving: { label: "Phục vụ khách cũ", variant: "secondary" },
};
const steps: Record<BillingProviderStep, string> = {
  key: "Khóa API",
  webhook: "Webhook",
  offer: "Bảng giá đã công bố",
  products: "Sản phẩm của bảng giá",
};
const dashboards: Record<BillingProvider, Record<BillingProviderCard["environment"], string>> = {
  polar: { production: "https://polar.sh/dashboard", sandbox: "https://sandbox.polar.sh/dashboard" },
  dodo: { production: "https://app.dodopayments.com", sandbox: "https://app.dodopayments.com" },
};

export const useProviders = () => useBilling(BillingProviderCard.array(), "providers");
/** Có khóa dùng được, nên hỏi được cổng. Chưa chắc đã đủ điều kiện bán. */
export const canCall = (card: BillingProviderCard) => !card.missing.includes("key");
export const missingSteps = (card: BillingProviderCard) => card.missing.map((step) => steps[step].charAt(0).toLowerCase() + steps[step].slice(1)).join(", ");

/** Phí và phần còn lại của một kỳ Pro, chưa tính thuế vì cổng tính phí trên cả thuế. */
function feeOf(offer: BillingOffer, provider: BillingProvider) {
  const fee = provider === "polar" ? offer.values : offer.links.find((link) => link.provider === provider);
  if (!fee) return null;
  const cents = Math.ceil((offer.values.proPriceCents * fee.feeEstimateBps) / 10_000) + fee.feeEstimateFixedCents;
  return { cents, kept: offer.values.proPriceCents - cents };
}

function Step({ done, title, children }: { done: boolean; title: string; children?: ReactNode }) {
  return (
    <li className="space-y-3 border-l-2 pl-4 data-[done=true]:border-primary" data-done={done}>
      <p className="font-medium">
        {title} <span className="font-normal text-muted-foreground">/ {done ? "Xong" : "Chưa xong"}</span>
      </p>
      {children}
    </li>
  );
}

function KeyForm({ card }: { card: BillingProviderCard }) {
  const prefix = card.environment === "production" ? "dodo_live_" : "dodo_test_";
  return (
    <Action
      method="PUT"
      path={"providers/" + card.id + "/key"}
      schema={BillingProviderCard}
      label={card.fingerprint ? "Thay khóa" : "Kiểm tra và lưu khóa"}
      body={(data, reason) =>
        SetProviderKey.parse({ apiKey: data.get("apiKey"), webhookSecret: data.get("webhookSecret") || undefined, reason })
      }
    >
      <p className="text-muted-foreground">
        Tạo khóa có quyền ghi trong trang quản trị {card.name}, phần Developer. Khóa bắt đầu bằng {prefix}. Hệ thống gọi thử rồi mới lưu, và không hiện lại khóa.
      </p>
      <div className={grid}>
        <label>
          Khóa API
          <input name="apiKey" type="password" autoComplete="off" required minLength={10} maxLength={500} className={field} />
        </label>
        <label>
          Khóa webhook (bỏ trống nếu để hệ thống tự tạo)
          <input name="webhookSecret" type="password" autoComplete="off" maxLength={210} placeholder="whsec_…" className={field} />
        </label>
      </div>
    </Action>
  );
}

function Setup({ card, offer, onOffers }: { card: BillingProviderCard; offer: BillingOffer | undefined; onOffers: () => void }) {
  const { secrets, publish } = useContext(Context);
  const has = (step: BillingProviderStep) => !card.missing.includes(step);
  const byCms = card.keySource === "cms";
  return (
    <ol className="space-y-6">
      <Step done={has("key")} title={steps.key}>
        {!byCms ? (
          <p>Khóa và tổ chức được đặt lúc deploy, không sửa ở đây.</p>
        ) : !secrets ? (
          <p>Bạn cần quyền quản lý khóa để kết nối cổng này.</p>
        ) : has("key") ? (
          <details className="space-y-3">
            <summary className="cursor-pointer underline">Thay khóa {card.fingerprint}</summary>
            <KeyForm key={card.changedAt} card={card} />
          </details>
        ) : (
          <KeyForm key={card.changedAt} card={card} />
        )}
      </Step>
      <Step done={has("webhook")} title={steps.webhook}>
        <p className="text-muted-foreground">Địa chỉ nhận: {card.webhookUrl}</p>
        {byCms && !card.webhookReachable && (
          <p>{card.name} không gọi tới được địa chỉ này. Hãy dán khóa webhook cùng lúc với khóa API.</p>
        )}
        {byCms && secrets && has("key") && card.webhookReachable && (
          <Action
            path={"providers/" + card.id + "/webhook"}
            schema={BillingProviderCard}
            label={has("webhook") ? "Tạo lại webhook" : "Tạo webhook"}
          />
        )}
      </Step>
      <Step done={has("offer")} title={steps.offer}>
        {!has("offer") && (
          <Button variant="outline" onClick={onOffers}>
            Mở Bảng giá
          </Button>
        )}
      </Step>
      <Step done={has("offer") && has("products")} title={steps.products}>
        {offer && has("key") && !has("products") && byCms ? (
          publish ? (
            <Action
              path={"offers/" + offer.id + "/providers/" + card.id + "/products"}
              schema={BillingOffer}
              label={"Tạo sản phẩm theo bảng giá v" + offer.version}
            >
              <p>
                Tạo Pro {money(offer.values.proPriceCents)} mỗi tháng và gói nạp 1 USD ở {card.name}. Nếu đã có sản phẩm, chọn lại ở Bảng giá.
              </p>
            </Action>
          ) : (
            <p>Bạn cần quyền công bố để tạo sản phẩm.</p>
          )
        ) : (
          offer &&
          !has("products") && (
            <Button variant="outline" onClick={onOffers}>
              Chọn sản phẩm ở Bảng giá
            </Button>
          )
        )}
      </Step>
    </ol>
  );
}

function Switch({ card, current, offer, salesEnabled }: { card: BillingProviderCard; current: BillingProviderCard | undefined; offer: BillingOffer | undefined; salesEnabled: boolean }) {
  const { publish } = useContext(Context);
  const [open, setOpen] = useState(false);
  // Đang đóng bán thì được chọn trước, rồi nối sản phẩm sau.
  const blocking = card.missing.filter((step) => step === "key" || step === "webhook" || salesEnabled);
  const fee = offer && feeOf(offer, card.id);
  if (card.selected) return null;
  if (blocking.length)
    return <p className="text-muted-foreground">Chưa dùng để bán được. Còn thiếu: {missingSteps({ ...card, missing: blocking })}.</p>;
  if (!publish) return <p>Bạn cần quyền công bố để đổi cổng bán.</p>;
  if (!open) return <Button onClick={() => setOpen(true)}>Dùng {card.name} để bán</Button>;
  return (
    <div className="space-y-4 rounded-lg border p-4">
      <h4 className="font-semibold">Chuyển lần mua mới sang {card.name}</h4>
      <ul className="list-disc space-y-1 pl-5">
        <li>
          {salesEnabled
            ? "Khách bấm mua sau lúc này sẽ trả tiền ở " + card.name + "."
            : "Đang tạm dừng bán. Chuyển cổng không tự mở bán lại."}
        </li>
        {current && (
          <li>
            {current.name} còn {current.liveSubscriptions} thuê bao. Các thuê bao này vẫn gia hạn, hoàn tiền và quản lý ở {current.name}, nên đừng gỡ kết nối.
          </li>
        )}
        <li>Trang thanh toán đã mở trước lúc này vẫn trả tiền được ở cổng cũ.</li>
        {fee && offer && (
          <li>
            Mỗi kỳ Pro {money(offer.values.proPriceCents)}: phí dự kiến {money(fee.cents)}, còn lại khoảng {money(fee.kept)} trước thuế.
          </li>
        )}
        <li>Giá trên landing tự đổi. Trang điều khoản, riêng tư và hoàn tiền chỉ đổi khi build lại landing.</li>
        {card.id !== "polar" && <li>App desktop bản cũ chỉ mở được Polar. Người dùng bản đó phải cập nhật, hoặc mua ở trang Profile trên web.</li>}
      </ul>
      <Action
        primary
        method="PUT"
        path="active-provider"
        schema={BillingProviderCard.array()}
        label={"Chuyển sang " + card.name}
        body={(_, reason) => SetActiveProvider.parse({ provider: card.id, reason })}
      />
      <Button variant="ghost" onClick={() => setOpen(false)}>
        Không chuyển
      </Button>
    </div>
  );
}

export function Providers({ salesEnabled, onOffers }: { salesEnabled: boolean; onOffers: () => void }) {
  const query = useProviders();
  const offers = useBilling(BillingOffer.array(), "offers");
  if (!query.data || query.isError) return <Loading query={query} />;
  if (!offers.data || offers.isError) return <Loading query={offers} />;
  const cards = query.data;
  const offer = offers.data.find(({ status }) => status === "published");
  const current = cards.find(({ selected }) => selected);
  return (
    <div className="space-y-4">
      <h2 className="text-lg font-semibold">Cổng thanh toán</h2>
      <p>Cổng được chọn chỉ quyết định lần mua mới. Khách đã mua ở cổng nào thì vẫn gia hạn và hoàn tiền ở cổng đó.</p>
      {cards.map((card) => (
        <section key={card.id} aria-label={card.name} className={block}>
          <div className={row}>
            <h3 className="text-base font-semibold">{card.name}</h3>
            <Badge variant={states[card.state].variant}>{states[card.state].label}</Badge>
            {card.selected && card.state !== "active" && <Badge variant="outline">Đang được chọn để bán</Badge>}
            {card.selected && !salesEnabled && <Badge variant="outline">Đang đóng bán</Badge>}
            <a className="underline" href={dashboards[card.id][card.environment]} target="_blank" rel="noreferrer">
              Mở trang quản trị
            </a>
          </div>
          <dl className="grid grid-cols-2 gap-4 xl:grid-cols-3">
            {Object.entries({
              "Chế độ": card.environment === "production" ? "Thật" : "Thử",
              "Tài khoản": card.accountId || "Chưa có",
              "Thuê bao còn chạy": card.liveSubscriptions,
              "Đơn đã nhận": card.orders,
              "Webhook gần nhất": date(card.lastEventAt),
              "Đối soát gần nhất": date(card.lastReconciledAt),
            }).map(([label, value]) => (
              <div key={label}>
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="font-medium">{value}</dd>
              </div>
            ))}
          </dl>
          <details className="space-y-4" open={card.missing.length > 0 && (card.selected || card.keySource === "cms")}>
            <summary className="cursor-pointer underline">
              {card.missing.length ? "Các bước kết nối, còn thiếu: " + missingSteps(card) : "Các bước kết nối, đã đủ"}
            </summary>
            <Setup card={card} offer={offer} onOffers={onOffers} />
            {card.id === "dodo" && (
              <p className="text-muted-foreground">
                Trong trang quản trị Dodo, hãy tắt Adaptive Currency để khách trả đúng giá USD, và xem giới hạn mỗi lượt ở phần Pricing.
              </p>
            )}
            {card.changedBy && (
              <p className="text-muted-foreground">
                Kết nối sửa lần cuối bởi {card.changedBy} lúc {date(card.changedAt)}.
              </p>
            )}
          </details>
          {canCall(card) && (
            <Action
              plain
              path={"providers/" + card.id + "/check"}
              schema={BillingProviderCheck}
              label={"Kiểm tra kết nối " + card.name}
              result={(result) =>
                result.ok ? (
                  <p>{date(result.checkedAt)} / Khóa và webhook dùng được.</p>
                ) : (
                  <ul className="list-disc pl-5">
                    {result.problems.map((problem) => (
                      <li key={problem}>{problem}</li>
                    ))}
                  </ul>
                )
              }
            />
          )}
          <Switch card={card} current={current} offer={offer} salesEnabled={salesEnabled} />
        </section>
      ))}
    </div>
  );
}
