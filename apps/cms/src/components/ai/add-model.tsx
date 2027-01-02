import {
  type Connection,
  guessKind,
  kindOfCapability,
  knownModel,
  mediaChoices,
  ModelName,
  modelSetup,
  providerInfo,
  type StudioModel,
} from "@app-hub/contracts";
import { useContext, useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useNavigate } from "@tanstack/react-router";
import { connectionProblem } from "./agent-rules";
import { useModelList } from "./model-list";
import { overlaps } from "./model-fields";
import { operations, useAgent } from "./setup";
import { Cards, Choice, Field, row, Studio } from "./shared";

type Capability = StudioModel["capability"];
const notes: Partial<Record<Capability, string>> = {
  "image.generate.v1": "Từ mô tả bằng chữ",
  "image.edit.v1": "Từ ảnh người dùng gửi lên",
  "video.generate.v1": "Từ mô tả bằng chữ",
  "video.edit.v1": "Từ video người dùng gửi lên",
  "video.extend.v1": "Làm video dài thêm",
  "speech.generate.v1": "Đọc văn bản thành tiếng",
};

/** Hỏi đúng ba điều: dùng để làm gì, gọi qua đâu, model nào. Phần còn lại điền sẵn và sửa được sau. */
export function AddModel({
  accounts,
  models,
  initial,
  remember,
  add,
  close,
}: {
  accounts: Connection[];
  models: StudioModel[];
  initial?: string;
  remember: (id: string) => void;
  add: (m: StudioModel) => void;
  close: () => void;
}) {
  const { app } = useContext(Studio);
  const navigate = useNavigate();
  const agent = useAgent(app);
  const count = agent.data?.settings.scope === "agent" ? agent.data.settings.value.models.length : undefined;
  const active = accounts.filter((a) => a.enabled);
  const [accountId, pick] = useState(initial ?? (active.length === 1 ? active[0]!.id : ""));
  const account = active.find((a) => a.id === accountId);
  const full = models.length >= 128;
  const [capability, aim] = useState<Capability | null>(null);
  const [agentSelected, selectAgent] = useState(false);
  const form = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      form.current?.querySelector("select")?.focus({ preventScroll: true });
      form.current?.scrollIntoView({ block: "start" });
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  const [typed, type] = useState<string | null>(null);
  const list = useId();
  const hint = useId();
  const problem =
    connectionProblem(account) ||
    (agent.isError
      ? "Chưa đọc được cấu hình Emotion."
      : count === undefined
        ? "Đang kiểm tra Emotion…"
        : count >= 16
          ? "Đã đủ 16 model Emotion."
          : "");
  const chat = agentSelected || (full && !problem);
  const { list: listed, reload, note, busy, allowed: canList } = useModelList(account, !chat && !full);
  const provider = account?.provider ?? "simulated";
  const purposes = (Object.keys(notes) as Capability[]).filter((c) =>
    mediaChoices(provider, knownModel(provider, c) ?? "", c),
  );
  const purpose = capability && purposes.includes(capability) ? capability : purposes[0]!;
  const suggested = knownModel(provider, purpose);
  const kind = kindOfCapability(purpose);
  const fits = (listed ?? []).filter((name) => [kind, null].includes(guessKind(name)));
  // ViLao liệt kê cả tên nhóm "tts" khi khóa chỉ có quyền gọi từng model con.
  const directSpeech = provider === "vilao" && kind === "speech"
    ? fits.find((name) => name === "eleven_v4") ?? fits.find((name) => guessKind(name) === "speech" && name !== "tts")
    : undefined;
  const preset = !listed
    ? canList && busy
      ? undefined
      : suggested
    : suggested && listed.includes(suggested)
      ? suggested
      : directSpeech ?? fits.find((name) => guessKind(name) === kind && !(provider === "vilao" && name === "tts"));
  const model = typed ?? preset ?? "";
  const guessed = guessKind(model);
  const setup = ModelName.safeParse(model).success ? modelSetup(provider, model, purpose) : null;
  const names = listed ?? (suggested ? [suggested] : []);
  const submit = () => {
    if (!account || chat || full || !setup) return;
    const next: StudioModel = {
      ...setup,
      enabled: true,
      isDefault: true,
      providerAccountId: account.id,
      model,
      evidence: "",
      refundPercent: null,
    };
    next.isDefault = !models.some((m) => m.enabled && m.isDefault && overlaps(m, next));
    add(next);
  };
  return (
    <div ref={form} className="scroll-mt-20 space-y-5 rounded-lg border border-input p-4 sm:p-5">
      <h3 className="font-semibold">Thêm model</h3>
      <div className="sm:max-w-md">
        <Choice
          title="Kết nối"
          value={account?.id ?? ""}
          options={{
            "": "Chọn kết nối",
            ...Object.fromEntries(active.map((a) => [a.id, a.label + " (" + providerInfo[a.provider].name + ")"])),
          }}
          set={(id) => {
            remember(id);
            pick(id);
            aim(null);
            selectAgent(false);
            type(null);
          }}
        />
        {account?.baseUrl && <p className="mt-2 font-mono text-sm text-muted-foreground">{account.baseUrl}</p>}
      </div>
      {!account ? (
        <p role="status">
          {accountId
            ? connectionProblem(accounts.find((a) => a.id === accountId))
            : "Chọn kết nối để xem các mục đích được hỗ trợ."}
        </p>
      ) : (
        <>
          <Cards<Capability | "agent">
            title="Dùng để làm gì"
            value={chat ? "agent" : full ? null : purpose}
            set={(c) => {
              selectAgent(c === "agent");
              if (c !== "agent") {
                if (c !== purpose) type(null);
                aim(c);
              }
            }}
            options={[
              {
                value: "agent",
                name: "AI viết code / Chat",
                group: "Trợ lý Emotion",
                wide: true,
                disabled: !!problem,
                note: (
                  <>
                    {problem || "Viết, sửa mã cảnh và chỉnh project trong Chat. Hỗ trợ viết nội dung cho DNA và Brand."}
                    <span className="mt-1 block">Tính theo token · Cấu hình tại Emotion</span>
                  </>
                ),
              },
              ...purposes.map((value, i) => ({
                value,
                name: operations[value],
                note: notes[value],
                disabled: full,
                group: i === 0 ? "Ảnh, video và lời đọc" : undefined,
              })),
            ]}
          />
          {agent.isError && (
            <Button type="button" variant="outline" onClick={() => void agent.refetch()}>
              Thử tải lại Emotion
            </Button>
          )}
          {full && <p role="status">Đã đủ 128 model media.</p>}
          {chat ? (
            <div className="space-y-3">
              <p>
                Giữ kết nối <strong>{account.label}</strong>. Chọn tên model, đặt giá và kiểm tra khả năng gọi công cụ ở
                bước sau.
              </p>
              <div className={row}>
                <Button
                  type="button"
                  disabled={!!problem}
                  onClick={() =>
                    void navigate({
                      to: "/apps/$app/ai",
                      params: { app },
                      search: { tab: "agent", connection: account.id, intent: "add" },
                    })
                  }
                >
                  Tiếp tục với Emotion
                </Button>
                <Button type="button" variant="ghost" onClick={close}>
                  Hủy
                </Button>
              </div>
            </div>
          ) : (
            !full && (
              <>
                <div className="space-y-2 sm:max-w-md">
                  <Field title="Tên model">
                    <Input
                      className="font-mono"
                      list={list}
                      maxLength={200}
                      autoComplete="off"
                      spellCheck={false}
                      aria-describedby={hint}
                      placeholder="Tên đúng như trong tài liệu nhà cung cấp"
                      value={model}
                      onChange={(e) => type(e.target.value.trim())}
                      onKeyDown={(e) => {
                        if (e.key !== "Enter") return;
                        e.preventDefault();
                        submit();
                      }}
                    />
                  </Field>
                  <datalist id={list}>
                    {names.map((name) => (
                      <option key={name} value={name} />
                    ))}
                  </datalist>
                  <p id={hint} className="text-sm text-muted-foreground">
                    {model && !setup
                      ? "Tên model này chưa dùng được cho mục đích đã chọn."
                      : note ||
                        (listed
                          ? `Khóa này có ${listed.length} model, ${fits.length} tên có thể hợp với mục đích đã chọn. ` +
                            (model && !listed.includes(model)
                              ? "Tên đang nhập không có trong danh sách nên có thể bị từ chối."
                              : guessed && guessed !== kind
                                ? "Tên đang nhập có vẻ dành cho mục đích khác, hãy chạy thử trước khi duyệt."
                                : "")
                          : canList && busy
                            ? "Đang lấy danh sách model của khóa này…"
                            : suggested
                              ? "Đã điền model được hỗ trợ sẵn. Có thể đổi sang tên khác."
                              : "Gõ tên model, hoặc lấy danh sách từ nhà cung cấp.")}
                  </p>
                  {fits.length > 0 && (
                    <div className="flex flex-wrap gap-2" role="group" aria-label="Model của khóa này">
                      {fits.slice(0, 12).map((name) => (
                        <Button
                          key={name}
                          type="button"
                          size="sm"
                          variant={name === model ? "secondary" : "outline"}
                          aria-pressed={name === model}
                          className="max-w-full font-mono"
                          onClick={() => type(name)}
                        >
                          <span className="truncate">{name}</span>
                        </Button>
                      ))}
                    </div>
                  )}
                  {canList && (
                    <Button type="button" size="sm" variant="outline" disabled={busy} onClick={reload}>
                      Lấy danh sách model
                    </Button>
                  )}
                </div>
                <div className={row}>
                  <Button type="button" disabled={!setup} onClick={submit}>
                    Thêm vào danh mục
                  </Button>
                  <Button type="button" variant="ghost" onClick={close}>
                    Hủy
                  </Button>
                </div>
              </>
            )
          )}
        </>
      )}
      {(!account || (full && !chat)) && (
        <Button type="button" variant="ghost" onClick={close}>
          Hủy
        </Button>
      )}
    </div>
  );
}
