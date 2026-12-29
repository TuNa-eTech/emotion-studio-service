import { formatNumber } from "@/lib/format";
import {
  AgentCalling,
  AgentEffort,
  AgentEstimate,
  AgentPreview,
  providerInfo,
  vndToMicros,
  type AgentSettings,
  type AgentModelSettings as Model,
  type Connection,
} from "@app-hub/contracts";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { useContext, useEffect, useId, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { request } from "@/lib/api";
import { Check, Choice, Field, grid, Num, row, Studio } from "./shared";
import { SetupSteps, useConnections, useApprovals, useTrial, useCatalog } from "./setup";
import { AudienceEditor } from "./audience";
import { Formula } from "./price";
import { formatUsd } from "./usd";
import { AgentTest } from "./agent-test";
import { AddAgent } from "./add-agent";
import { useModelList } from "./model-list";
import { connectionProblem, minimumCredits, modelErrors, sameTarget, targetProblem } from "./agent-rules";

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
      {Number.isSafeInteger(m.ceilingCredits) && m.ceilingCredits > 0 && (
        <p>
          Cần tối thiểu <strong>{formatNumber(minimumCredits(m.ceilingCredits))} credit</strong> để bắt đầu. Mỗi tin giữ
          tối đa bằng trần, chỉ thu phần sử dụng và trả lại phần dư. Cấp tay dùng được cả trên Free và Trial.
        </p>
      )}
      {!price.cachedMicros && <p>Giá dùng lại đang bằng 0. Xác minh nhà cung cấp miễn phí phần này.</p>}
      {data && (
        <div className="rounded-lg bg-muted p-3">
          <p>Ví dụ 8 lần gọi, tổng 150.000 token vào (70% dùng lại) và 6.000 token ra.</p>
          <p>
            Chi phí {formatUsd(data.costMicros)} USD · Thu {formatNumber(data.credits)} credit. Với quà Trial mỗi tháng,
            ước tính tối đa {formatNumber(data.trialMessages)} tin.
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
  index,
  budget,
  v,
  edit,
  accounts,
  update,
  remove,
}: {
  m: Model;
  index: number;
  budget: number;
  accounts: Connection[];
  update: (p: Partial<Model>) => void;
  remove: () => void;
} & Omit<Props, "set">) {
  const { app } = useContext(Studio);
  const id = useId();
  const account = accounts.find((c) => c.id === m.providerAccountId);
  const lookup = useModelList(account, false);
  const issue = connectionProblem(account);
  const errors = modelErrors(m, v.models);
  const duplicate = v.models.findIndex((x) => x !== m && m.model && sameTarget(x, m));
  const matches = lookup.list?.filter((name) => name.toLowerCase().includes(m.model.toLowerCase()));
  const patch = (p: Partial<Model["calling"]>) => update({ calling: { ...m.calling, ...p } });
  const example = { price: m.price, formula: v.formula };
  const { data, isError } = useQuery({
    queryKey: ["studio", app, "estimate", example],
    queryFn: () => request(AgentEstimate, "POST", "/apps/" + app + "/studio/agent/estimate", example),
    enabled: AgentPreview.safeParse(example).success && m.price.inputMicros > 0 && m.price.outputMicros > 0,
    retry: false,
  });
  const choices = Object.fromEntries(
    accounts
      .filter((c) => !connectionProblem(c))
      .map((c) => [c.id, c.label + " (" + providerInfo[c.provider].name + ")"]),
  );
  return (
    <article id={"agent-model-" + index} tabIndex={-1} className="space-y-4 rounded-xl border p-4">
      {issue && <p role="alert">{issue}</p>}
      {errors.length > 0 && (
        <p className="text-destructive" role="status">
          {errors.join(" ")}
        </p>
      )}
      {duplicate >= 0 && (
        <p>
          Cùng đích gọi với{" "}
          <Button
            type="button"
            variant="link"
            onClick={() => document.getElementById("agent-model-" + duplicate)?.focus()}
          >
            {v.models[duplicate]?.name} · {v.models[duplicate]?.id}
          </Button>
          . Kiểm tra trước khi giữ cả hai biến thể.
        </p>
      )}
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
          {edit && (
            <Button type="button" variant="outline" onClick={remove}>
              Xóa model
            </Button>
          )}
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
            options={{
              "": "Chọn kết nối",
              ...(issue && m.providerAccountId
                ? { [m.providerAccountId]: (account?.label ?? "Kết nối cũ") + " · Không khả dụng" }
                : {}),
              ...choices,
            }}
            set={(providerAccountId) => {
              update({ providerAccountId, model: "" });
            }}
          />
          <Field title="Model tại nhà cung cấp">
            <Input
              required
              list={id}
              autoComplete="off"
              data-provider-model
              maxLength={200}
              value={m.model}
              onChange={(e) => update({ model: e.target.value })}
              placeholder="Chọn hoặc nhập tên thật"
            />
          </Field>
          <datalist id={id}>
            {matches?.map((n) => (
              <option key={n} value={n} />
            ))}
          </datalist>
          {edit && lookup.allowed && !issue && (
            <Button type="button" variant="outline" disabled={lookup.busy} onClick={lookup.reload}>
              Lấy danh sách model
            </Button>
          )}
          <p className="text-sm text-muted-foreground sm:col-span-2" role="status">
            {lookup.note ||
              (lookup.list
                ? "Gõ để tìm hoặc nhập trực tiếp. Danh sách chưa xác nhận khả năng gọi công cụ."
                : "Nhập tên chính xác. Cần thử gọi công cụ trước khi duyệt.")}
          </p>
          {edit && !!matches?.length && (
            <div className={row + " col-span-full"}>
              {matches.slice(0, 8).map((name) => (
                <Button type="button" size="sm" variant="outline" key={name} onClick={() => update({ model: name })}>
                  <span className="truncate">{name}</span>
                </Button>
              ))}
            </div>
          )}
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
        {isError && <p role="alert">Chưa ước tính được giá. Kiểm tra giá, tỷ lệ và kết nối.</p>}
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
        key={JSON.stringify([account?.revision, m.providerAccountId, m.model, m.calling, m.efforts, m.vision, m.price])}
        m={m}
        reservedMicros={data?.reservedMicros}
        dailyMicros={budget}
        valid={!issue && !errors.length}
        simulated={account?.provider === "simulated"}
      />
    </article>
  );
}
export function AgentEditor({
  v,
  set,
  edit,
  live,
  first,
  limit,
  target,
}: Props & {
  live: boolean;
  first: boolean;
  limit?: number;
  target?: number;
}) {
  const { app } = useContext(Studio);
  const { connection, intent } = useSearch({ from: "/apps/$app/ai" });
  const navigate = useNavigate();
  const [adding, start] = useState(false);
  const [added, focus] = useState<number>();
  const connections = useConnections(app);
  const accounts = connections.data ?? [];
  const approvals = useApprovals(app);
  const catalog = useCatalog(app).data;
  const media = catalog?.published?.settings ?? (catalog?.revision === 0 ? catalog.settings : undefined);
  const trial = useTrial(app).data?.published?.settings;
  const active = v.models.filter((m) => m.enabled);
  const ready = active.filter((m) => approvals.data && !targetProblem(m, accounts, approvals.data));
  const empty = v.audience.mode === "selected" && v.audience.userIds.length === 0;
  const close = () => {
    start(false);
    if (intent)
      void navigate({
        to: "/apps/$app/ai",
        params: { app },
        search: { tab: "agent" },
        replace: true,
        ignoreBlocker: true,
        resetScroll: false,
      });
  };
  useEffect(() => {
    const index = added ?? target;
    if (index === undefined || intent === "add") return;
    const article = document.getElementById("agent-model-" + index);
    const input = article?.querySelector<HTMLInputElement>("input[data-provider-model]");
    const frame = requestAnimationFrame(() => {
      if (added !== undefined && input) input.focus();
      else article?.focus();
      article?.scrollIntoView({ block: "start" });
    });
    return () => cancelAnimationFrame(frame);
  }, [added, target, intent]);
  const add = (a: Connection) => {
    if (v.models.length >= 16 || connectionProblem(a)) return;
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
    close();
    focus(v.models.length);
    set({ ...v, models: [...v.models, model] });
  };
  return (
    <>
      <SetupSteps
        product="Emotion"
        steps={[
          { tab: "connections", name: "Kết nối trò chuyện", done: accounts.some((c) => !connectionProblem(c)) },
          { tab: "agent", name: "Đặt ngân sách ngày", done: v.dailyMicros > 0 },
          { tab: "agent", name: "Chọn model mặc định", done: active.some((m) => m.isDefault) },
          {
            tab: "agent",
            name: "Nhập giá",
            done: active.length > 0 && active.every((m) => m.price.inputMicros > 0 && m.price.outputMicros > 0),
          },
          { tab: "agent", name: "Duyệt model", done: active.length > 0 && ready.length === active.length },
          { tab: "agent", name: "Xác định người dùng", done: !empty },
          { tab: "agent", name: "Bật và công bố", done: live },
        ]}
      />
      <p className="text-sm">
        {media?.scope === "catalog"
          ? formatNumber(media.value.creditsPerUsd) + " credit/USD"
          : "Theo tỷ lệ credit/USD đang áp dụng"}{" "}
        ·{" "}
        <Link to="/apps/$app/ai" params={{ app }} search={{ tab: "catalog" }} className="underline">
          Model và giá
        </Link>{" "}
        ·{" "}
        <Link to="/apps/$app/ai" params={{ app }} search={{ tab: "trial" }} className="underline">
          Quà Trial ·{" "}
          {trial?.scope === "trial" && trial.value.enabled ? (trial.value.limits.chat ?? 0) + " tin/tháng" : "Chưa bật"}
        </Link>{" "}
        ·{" "}
        <Link to="/apps/$app/ai" params={{ app }} search={{ tab: "jobs" }} className="underline">
          Đối soát tin nhắn
        </Link>{" "}
        ·{" "}
        <Link to="/apps/$app/ai" params={{ app }} search={{ tab: "audit" }} className="underline">
          Nhật ký
        </Link>
      </p>
      {first && <p>Nên bắt đầu với nhóm thử. Chỉ mở rộng sau khi kiểm tra công cụ, chi phí và ví.</p>}
      {empty && <p role="status">Nhóm thử đang trống. Chưa có tài khoản nào gửi tin được.</p>}
      {connections.isPending || approvals.isPending ? (
        <p role="status">Đang kiểm tra kết nối…</p>
      ) : connections.isError || approvals.isError ? (
        <p role="alert">
          Chưa đọc được kết nối hoặc phê duyệt.{" "}
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              void connections.refetch();
              void approvals.refetch();
            }}
          >
            Thử lại
          </Button>
        </p>
      ) : (
        <p role="status">
          {!accounts.some((c) => !connectionProblem(c))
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
      )}
      {limit !== undefined && limit < v.dailyMicros && (
        <p>
          Chạy thử bị giới hạn bởi ngân sách đã công bố ({formatUsd(limit)} USD/ngày). Nếu cần tăng, công bố ngân sách
          trước.
        </p>
      )}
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
          index={i}
          budget={Math.min(v.dailyMicros, limit ?? v.dailyMicros)}
          m={m}
          v={v}
          edit={edit}
          accounts={accounts}
          update={(p) => set({ ...v, models: v.models.map((x) => (x === m ? { ...m, ...p } : x)) })}
          remove={() => {
            if (confirm("Xóa model này khỏi bản chỉnh sửa Emotion?")) {
              focus(undefined);
              set({ ...v, models: v.models.filter((x) => x !== m) });
            }
          }}
        />
      ))}
      {edit &&
        (v.models.length >= 16 ? (
          <p role="status">Đã đủ 16 model Emotion. Hãy sửa hoặc xóa một model trước khi thêm.</p>
        ) : adding || intent === "add" ? (
          connections.data && (
            <AddAgent
              key={connection}
              accounts={accounts}
              initial={connection}
              close={() => {
                close();
                requestAnimationFrame(() => document.getElementById("agent-add")?.focus());
              }}
              add={add}
            />
          )
        ) : (
          <Button
            id="agent-add"
            type="button"
            variant="outline"
            onClick={(event) => {
              if (event.detail < 2) start(true);
            }}
          >
            Thêm model Emotion
          </Button>
        ))}
    </>
  );
}
