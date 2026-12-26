import {
  type Connection,
  ConnectionCheck,
  knownModel,
  mediaChoices,
  ModelName,
  modelSetup,
  providerInfo,
  type StudioModel,
} from "@app-hub/contracts";
import { useContext, useId, useState } from "react";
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
  if (!account) return <p>Bật hoặc tạo một kết nối trước khi thêm model.</p>;
  const { provider } = account;
  const purposes = (Object.keys(notes) as Capability[]).filter((c) =>
    mediaChoices(provider, knownModel(provider, c) ?? "", c),
  );
  const purpose = capability && purposes.includes(capability) ? capability : purposes[0]!;
  const suggested = knownModel(provider, purpose);
  const model = typed ?? suggested ?? "";
  const check = found?.accountId === account.id ? found.check : undefined;
  const setup = ModelName.safeParse(model).success ? modelSetup(provider, model, purpose) : null;
  const names = [...new Set([...(suggested ? [suggested] : []), ...(check?.models ?? [])])];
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
              : check?.status === "ok"
                ? `Có ${check.models.length} model, gõ để tìm. ` +
                  (model && !check.models.includes(model) ? "Tên đang nhập không có trong danh sách." : "")
                : check
                  ? "Chưa lấy được danh sách. Bạn vẫn có thể tự nhập tên."
                  : suggested
                    ? "Đã điền model được hỗ trợ sẵn. Có thể đổi sang tên khác."
                    : "Gõ tên model, hoặc lấy danh sách từ nhà cung cấp."}
          </p>
          {roles.includes("secrets") && (provider === "vilao" || provider === "custom") && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() =>
                void run(async () =>
                  setFound({
                    accountId: account.id,
                    check: await request(
                      ConnectionCheck,
                      "POST",
                      base(app) + "connections/" + account.id + "/models",
                    ),
                  }),
                )
              }
            >
              Lấy danh sách model
            </Button>
          )}
        </div>
      <div className={row}>
        <Button type="button" disabled={!setup || busy} onClick={submit}>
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
