import {
  type Connection,
  ConnectionCheck,
  guessKind,
  kindOfCapability,
  knownModel,
  mediaChoices,
  ModelName,
  modelSetup,
  providerInfo,
  type StudioModel,
} from "@app-hub/contracts";
import { useContext, useEffect, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { request } from "@/lib/api";
import { overlaps } from "./model-fields";
import { operations } from "./setup";
import { base, Cards, Choice, Field, row, Studio, useAction } from "./shared";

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
  add,
  close,
}: {
  accounts: Connection[];
  models: StudioModel[];
  initial?: string;
  add: (m: StudioModel) => void;
  close: () => void;
}) {
  const { app, roles } = useContext(Studio);
  const { run, busy, feedback } = useAction();
  const active = accounts.filter((a) => a.enabled);
  const [accountId, pick] = useState(active.find((a) => a.id === initial)?.id ?? active[0]?.id ?? "");
  const [capability, aim] = useState<Capability | null>(null);
  const [typed, type] = useState<string | null>(null);
  const [found, setFound] = useState<{ accountId: string; check: ConnectionCheck }>();
  const list = useId();
  const hint = useId();
  const account = active.find((a) => a.id === accountId);
  const canList = roles.includes("secrets") && (account?.provider === "vilao" || account?.provider === "custom");
  const load = (id: string) =>
    run(async () =>
      setFound({
        accountId: id,
        check: await request(ConnectionCheck, "POST", base(app) + "connections/" + id + "/models"),
      }),
    );
  // Lệnh đọc, không tính phí. Mỗi khóa chỉ gọi được model đã đăng ký nên cần danh sách trước khi gợi ý tên.
  useEffect(() => {
    if (canList) void load(accountId);
    // oxlint-disable-next-line react/exhaustive-deps
  }, [accountId, canList]);
  if (!account) return <p>Bật hoặc tạo một kết nối trước khi thêm model.</p>;
  const { provider } = account;
  const purposes = (Object.keys(notes) as Capability[]).filter((c) =>
    mediaChoices(provider, knownModel(provider, c) ?? "", c),
  );
  const purpose = capability && purposes.includes(capability) ? capability : purposes[0]!;
  const suggested = knownModel(provider, purpose);
  const check = found?.accountId === account.id ? found.check : undefined;
  const kind = kindOfCapability(purpose);
  const listed = check?.status === "ok" ? check.models : null;
  const fits = (listed ?? []).filter((name) => [kind, null].includes(guessKind(name)));
  const preset = !listed
    ? canList && busy
      ? undefined
      : suggested
    : suggested && listed.includes(suggested)
      ? suggested
      : fits.find((name) => guessKind(name) === kind);
  const model = typed ?? preset ?? "";
  const guessed = guessKind(model);
  const setup = ModelName.safeParse(model).success ? modelSetup(provider, model, purpose) : null;
  const names = listed ?? (suggested ? [suggested] : []);
  const submit = () => {
    if (!setup) return;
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
    <div className="space-y-5 rounded-lg border border-input p-4 sm:p-5">
      <h3 className="font-semibold">Thêm model</h3>
      <div className="sm:max-w-md">
        <Choice
          title="Kết nối"
          value={account.id}
          options={Object.fromEntries(active.map((a) => [a.id, a.label + " (" + providerInfo[a.provider].name + ")"]))}
          set={(id) => {
            pick(id);
            type(null);
          }}
        />
        {account.baseUrl && <p className="mt-2 font-mono text-sm text-muted-foreground">{account.baseUrl}</p>}
      </div>
      <Cards
        title="Dùng để làm gì"
        value={purpose}
        set={(c) => {
          aim(c);
          type(null);
        }}
        options={purposes.map((value) => ({ value, name: operations[value], note: notes[value] }))}
      />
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
              : listed
                ? `Khóa này có ${listed.length} model, ${fits.length} tên có thể hợp với mục đích đã chọn. ` +
                  (model && !listed.includes(model)
                    ? "Tên đang nhập không có trong danh sách nên có thể bị từ chối."
                    : guessed && guessed !== kind
                      ? "Tên đang nhập có vẻ dành cho mục đích khác, hãy chạy thử trước khi duyệt."
                      : "")
                : canList && busy
                  ? "Đang lấy danh sách model của khóa này…"
                : check
                  ? "Chưa lấy được danh sách. Bạn vẫn có thể tự nhập tên."
                  : suggested
                    ? "Đã điền model được hỗ trợ sẵn. Có thể đổi sang tên khác."
                    : "Gõ tên model, hoặc lấy danh sách từ nhà cung cấp."}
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
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => void load(account.id)}
            >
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
        {feedback}
      </div>
    </div>
  );
}
