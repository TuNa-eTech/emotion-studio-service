import { formatNumber } from "@/lib/format";
import {
  AgentCalling,
  AgentEffort,
  AgentEstimate,
  AgentPreview,
  ConnectionCheck,
  callingKey,
  vndToMicros,
  type AgentSettings,
  type AgentModelSettings as Model,
  type Connection,
} from "@app-hub/contracts";
import { useContext, useId, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { request } from "@/lib/api";
import { base, Check, Choice, Field, grid, Num, row, Studio, useAction } from "./shared";
import { SetupSteps, useConnections, useApprovals } from "./setup";
import { AudienceEditor } from "./audience";
import { Formula } from "./price";
import { formatUsd } from "./usd";
import { AgentTest } from "./agent-test";

const efforts = { low: "Thấp", medium: "Vừa", high: "Cao" };
const prices = { input: "Đầu vào", cached: "Đầu vào dùng lại", output: "Đầu ra" };
const keys = ["input", "cached", "output"] as const;
function convert(p: Model["price"], rate: number | undefined) {
  const result = { ...p };
  for (const key of keys) {
    const k = `${key}Vnd` as const;
    const usd = `${key}Micros` as const;
    if (rate) {
      const n = p[k] ?? Math.round((p[usd] * rate) / 1e6);
      result[k] = n;
      result[usd] = vndToMicros(n, rate);
    } else delete result[k];
  }
  return result;
}
function Pricing({
  m,
  v,
  update,
  data,
}: {
  data?: typeof AgentEstimate._output;
  m: Model;
  v: AgentSettings;
  update: (p: Partial<Model>) => void;
}) {
  const { price } = m;
  const rate = v.vndPerUsd;
  const vnd = keys.some((k) => price[`${k}Vnd`] !== undefined);
  return (
    <>
      <h4 className="font-semibold">Giá mỗi triệu token</h4>
      {rate ? (
        <Check
          title="Nhập giá bằng VND"
          value={vnd}
          set={(on) => update({ price: convert(price, on ? rate : undefined) })}
        />
      ) : (
        <p>Nhập tỷ giá ở trên nếu cần dùng VND.</p>
      )}
      <div className={grid}>
        {keys.map((k) =>
          vnd ? (
            <Num
              key={k}
              title={prices[k] + " (VND)"}
              value={price[`${k}Vnd`] ?? 0}
              set={(n) => update({ price: convert({ ...price, [k + "Vnd"]: n }, rate) })}
            />
          ) : (
            <Num
              key={k}
              title={prices[k] + " (USD)"}
              scale={1e6}
              value={price[`${k}Micros`]}
              set={(n) => update({ price: { ...price, [k + "Micros"]: n } })}
            />
          ),
        )}
      </div>
      {!price.inputMicros || !price.outputMicros ? <p>Nhập giá đầu vào và đầu ra để xem phí.</p> : null}
      {price.cachedMicros > price.inputMicros && <p role="alert">Giá dùng lại cao hơn đầu vào. Kiểm tra bảng giá.</p>}
      {[price.inputMicros, price.outputMicros].some((n) => n > 0 && n < 10000) && (
        <p role="alert">Giá rất thấp. Nếu giá tính cho 1.000 token, hãy nhân 1.000.</p>
      )}
      <Num
        title="Trần credit mỗi tin nhắn"
        min={1}
        value={m.ceilingCredits}
        set={(ceilingCredits) => update({ ceilingCredits })}
      />
      {data && (
        <div className="rounded-lg bg-muted p-3">
          <p>Ví dụ 8 lần gọi, tổng 150.000 token vào (70% dùng lại) và 6.000 token ra.</p>
          <p>
            Chi phí {formatUsd(data.costMicros)} USD · Thu {formatNumber(data.credits)} credit. Trần tương đương{" "}
            {formatNumber(Math.floor(m.ceilingCredits / data.credits))} tin như vậy. Trial mỗi tháng tối đa{" "}
            {formatNumber(data.trialMessages)} tin.
          </p>
          {data.credits > m.ceilingCredits && (
            <strong role="alert">Trần chưa đủ một tin mẫu. Tăng trần để tránh dừng sớm.</strong>
          )}
        </div>
      )}
    </>
  );
}
type Props = { v: AgentSettings; set: (s: AgentSettings) => void; edit: boolean };
function ModelEditor({
  m,
  v,
  edit,
  accounts,
  update,
  remove,
}: { m: Model; accounts: Connection[]; update: (p: Partial<Model>) => void; remove: () => void } & Omit<Props, "set">) {
  const { app, roles } = useContext(Studio);
  const action = useAction();
  const id = useId();
  const account = accounts.find((c) => c.id === m.providerAccountId);
  const [list, show] = useState<ConnectionCheck>();
  const patch = (p: Partial<Model["calling"]>) => update({ calling: { ...m.calling, ...p } });
  const example = { price: m.price, formula: v.formula };
  const { data } = useQuery({
    queryKey: ["studio", app, "estimate", example],
    queryFn: () => request(AgentEstimate, "POST", "/apps/" + app + "/studio/agent/estimate", example),
    enabled: AgentPreview.safeParse(example).success && m.price.inputMicros > 0 && m.price.outputMicros > 0,
    retry: false,
  });
  const choices = Object.fromEntries(accounts.map((c) => [c.id, c.label]));
  return (
    <article className="space-y-4 rounded-xl border p-4">
      <fieldset className="min-w-0 space-y-4" disabled={!edit}>
        <div className={row}>
          <strong>
            {m.name || "Model mới"} {m.isDefault && "· Mặc định"}
          </strong>
          <Check
            title="Bật model"
            value={m.enabled}
            set={(enabled) => update({ enabled, isDefault: enabled && m.isDefault })}
          />
          <Button type="button" variant="outline" onClick={remove}>
            Xóa model
          </Button>
        </div>
        <div className={grid}>
          <Field title="Tên hiển thị">
            <Input required maxLength={100} value={m.name} onChange={(e) => update({ name: e.target.value })} />
          </Field>
          <Field title="Mã model (chữ thường, số, gạch nối)">
            <Input required maxLength={40} value={m.id} onChange={(e) => update({ id: e.target.value })} />
          </Field>
          <Choice
            title="Kết nối"
            value={m.providerAccountId}
            options={{ "": "Chọn kết nối", ...choices }}
            set={(providerAccountId) => {
              show(undefined);
              update({ providerAccountId, model: "" });
            }}
          />
          <Field title="Model tại nhà cung cấp">
            <Input
              required
              list={id}
              value={m.model}
              onChange={(e) => update({ model: e.target.value })}
              placeholder="Chọn hoặc nhập tên thật"
            />
          </Field>
          <datalist id={id}>
            {list?.models.map((n) => (
              <option key={n} value={n} />
            ))}
          </datalist>
          {roles.includes("secrets") && account && (
            <Button
              type="button"
              variant="outline"
              disabled={action.busy}
              onClick={() =>
                void action.run(async () =>
                  show(await request(ConnectionCheck, "POST", base(app) + "connections/" + account.id + "/models")),
                )
              }
            >
              Lấy danh sách model
            </Button>
          )}
          {list && (
            <p>
              {list.models.length
                ? "Chọn từ danh sách trong ô model."
                : "Không có danh sách. Nhập tên model trực tiếp."}
            </p>
          )}
          {action.feedback}
          <Num
            title="Ngữ cảnh (token)"
            min={1}
            value={m.contextTokens}
            set={(contextTokens) => update({ contextTokens })}
          />
          <Num
            title="Đầu ra tối đa (token)"
            min={1024}
            value={m.maxOutputTokens}
            set={(maxOutputTokens) => update({ maxOutputTokens })}
          />
          <Check title="Xem được ảnh" value={m.vision} set={(vision) => update({ vision })} />
        </div>
        {m.maxOutputTokens >= m.contextTokens && <p role="alert">Đặt đầu ra nhỏ hơn ngữ cảnh.</p>}
        <div className={row}>
          Mức suy nghĩ
          {AgentEffort.options.map((level) => (
            <Check
              key={level}
              title={efforts[level]}
              value={m.efforts.includes(level)}
              set={(on) => {
                const next = on ? [...m.efforts, level] : m.efforts.filter((x) => x !== level);
                update({
                  efforts: next,
                  defaultEffort:
                    m.defaultEffort && next.includes(m.defaultEffort) ? m.defaultEffort : (next[0] ?? null),
                });
              }}
            />
          ))}
          {m.efforts.length > 0 && (
            <Choice
              title="Mức mặc định"
              value={m.defaultEffort ?? m.efforts[0]!}
              options={Object.fromEntries(m.efforts.map((k) => [k, efforts[k]]))}
              set={(defaultEffort) => update({ defaultEffort })}
            />
          )}
        </div>
        <Pricing data={data} m={m} v={v} update={update} />
        <Field title="Ghi chú kiểm chứng">
          <Input maxLength={500} value={m.evidence} onChange={(e) => update({ evidence: e.target.value })} />
        </Field>
        <details>
          <summary>Nâng cao</summary>
          <Choice
            title="Giới hạn đầu ra"
            options={{ max_tokens: "max_tokens", max_completion_tokens: "max_completion_tokens" }}
            value={m.calling.outputField}
            set={(outputField) => patch({ outputField })}
          />
          <Check
            title="Gửi mức suy nghĩ"
            value={m.calling.reasoningEffort}
            set={(reasoningEffort) => patch({ reasoningEffort })}
          />
          <Check
            title="Yêu cầu số token khi trả lời từng phần"
            value={m.calling.includeUsage}
            set={(includeUsage) => patch({ includeUsage })}
          />
          <Check
            title="Gửi lại phần suy nghĩ trong lịch sử"
            value={m.calling.returnReasoning}
            set={(returnReasoning) => patch({ returnReasoning })}
          />
        </details>
      </fieldset>
      <AgentTest
        key={JSON.stringify({ ...m, evidence: undefined, name: undefined })}
        m={m}
        reservedMicros={data?.reservedMicros}
        dailyMicros={v.dailyMicros}
        simulated={account?.provider === "simulated"}
      />
    </article>
  );
}
export function AgentEditor({ v, set, edit, live }: Props & { live: boolean }) {
  const { app } = useContext(Studio);
  const accounts = useConnections(app).data?.filter((c) => c.enabled && c.provider !== "runway") ?? [];
  const approvals = useApprovals(app).data ?? [];
  const active = v.models.filter((m) => m.enabled);
  const ready = active.filter(
    (m) =>
      m.price.inputMicros &&
      m.price.outputMicros &&
      accounts.some(
        (c) =>
          c.id === m.providerAccountId &&
          (c.provider === "simulated" ||
            approvals.some(
              (a) =>
                a.model === m.model &&
                a.mapping === callingKey(m.calling) &&
                a.providerAccountId === c.id &&
                a.capability === "agent.chat.v1",
            )),
      ),
  );
  const add = () => {
    const a = accounts[0]!;
    const sim = a.provider === "simulated";
    let sequence = 1;
    while (v.models.some((m) => m.id === "emotion-" + sequence)) sequence++;
    const model: Model = {
      id: "emotion-" + sequence,
      name: "Emotion",
      isDefault: !active.length,
      enabled: true,
      model: sim ? "fixture" : "",
      providerAccountId: a.id,
      contextTokens: 128000,
      maxOutputTokens: 8192,
      vision: false,
      efforts: [],
      defaultEffort: null,
      ceilingCredits: 50000,
      evidence: "",
      calling: AgentCalling.parse({}),
      price: sim
        ? { inputMicros: 1000000, cachedMicros: 500000, outputMicros: 2000000 }
        : { inputMicros: 0, cachedMicros: 0, outputMicros: 0 },
    };
    set({ ...v, models: [...v.models, model] });
  };
  return (
    <>
      <SetupSteps
        product="Emotion"
        steps={[
          { tab: "connections", name: "Kết nối trò chuyện", done: accounts.length > 0 },
          { tab: "agent", name: "Đặt ngân sách ngày", done: v.dailyMicros > 0 },
          { tab: "agent", name: "Chọn model mặc định", done: active.some((m) => m.isDefault) },
          {
            tab: "agent",
            name: "Nhập giá",
            done: active.length > 0 && active.every((m) => m.price.inputMicros > 0 && m.price.outputMicros > 0),
          },
          { tab: "agent", name: "Duyệt model", done: active.length > 0 && ready.length === active.length },
          { tab: "agent", name: "Bật và công bố", done: live },
        ]}
      />
      <p role="status">
        {!accounts.length
          ? "Tạo kết nối trò chuyện trong thẻ Kết nối."
          : !v.dailyMicros
            ? "Đặt ngân sách ngày để chạy thử."
            : !active.length
              ? "Thêm hoặc bật một model."
              : ready.length < active.length
                ? "Kiểm tra kết nối, nhập giá và duyệt từng model."
                : !v.enabled
                  ? "Bật Emotion khi sẵn sàng."
                  : live
                    ? "Đang dùng bản đã công bố."
                    : "Kiểm tra thay đổi, lưu nháp rồi công bố."}
      </p>
      <fieldset disabled={!edit} className="min-w-0 space-y-3">
        <Check title="Bật Emotion" value={v.enabled} set={(enabled) => set({ ...v, enabled })} />
        <AudienceEditor agent value={v} edit={edit} set={(audience) => set({ ...v, audience })} />
        <div className={grid}>
          <Num
            title="Ngân sách mỗi ngày UTC (USD)"
            value={v.dailyMicros}
            scale={1e6}
            set={(dailyMicros) => set({ ...v, dailyMicros })}
          />
          <Num
            title="Tin nhắn mở cùng lúc mỗi người"
            min={1}
            max={100}
            value={v.maxOpenTurns}
            set={(maxOpenTurns) => set({ ...v, maxOpenTurns })}
          />
          <Field title="Tỷ giá VND cho 1 USD (tùy chọn)">
            <Input
              type="number"
              min={1000}
              max={1000000}
              value={v.vndPerUsd ?? ""}
              onChange={(e) => {
                const rate = e.target.valueAsNumber || undefined;
                set({
                  ...v,
                  vndPerUsd: rate,
                  models: v.models.map((m) =>
                    keys.some((k) => m.price[`${k}Vnd`] !== undefined) ? { ...m, price: convert(m.price, rate) } : m,
                  ),
                });
              }}
            />
          </Field>
          <Check
            title="Tính giá như model ảnh, video và âm thanh"
            value={!v.formula}
            set={(same) => set({ ...v, formula: same ? null : { method: "margin", basisPoints: 2000 } })}
          />
          {v.formula && <Formula v={v.formula} set={(formula) => set({ ...v, formula })} />}
        </div>
        {active.length > 0 && (
          <>
            <Choice
              title="Model mặc định"
              value={active.find((m) => m.isDefault)?.id ?? ""}
              options={{
                "": "Chọn model mặc định",
                ...Object.fromEntries(active.map((m) => [m.id, m.name + " · " + m.id])),
              }}
              set={(id) => set({ ...v, models: v.models.map((m) => ({ ...m, isDefault: m.enabled && m.id === id })) })}
            />
            {!active.some((m) => m.isDefault) && <p role="alert">Hãy chọn model mặc định khác trước khi lưu.</p>}
          </>
        )}
        {v.enabled && !active.length && <p role="alert">Thêm model mặc định hoặc tắt Emotion.</p>}
      </fieldset>
      {v.models.map((m, i) => (
        <ModelEditor
          key={i}
          m={m}
          v={v}
          edit={edit}
          accounts={accounts}
          update={(p) => set({ ...v, models: v.models.map((x) => (x === m ? { ...m, ...p } : x)) })}
          remove={() => set({ ...v, models: v.models.filter((x) => x !== m) })}
        />
      ))}
      {edit && (
        <Button type="button" variant="outline" disabled={!accounts.length || v.models.length >= 16} onClick={add}>
          Thêm model Emotion
        </Button>
      )}
    </>
  );
}
