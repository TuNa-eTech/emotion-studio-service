import { AudienceLookup, AudienceUser, type StudioCatalog } from "@app-hub/contracts";
import { useContext, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ApiRequestError, request } from "@/lib/api";
import { base, Choice, Field, row, Studio } from "./shared";

type Audience = NonNullable<StudioCatalog["audience"]>;

export function audienceLabel(value: StudioCatalog) {
  const a = value.audience;
  if (a?.mode !== "selected") return "Tất cả tài khoản đủ điều kiện";
  return a.userIds.length ? `Nhóm thử gồm ${a.userIds.length} tài khoản` : "Nhóm trống, chặn tạo AI và mua mới";
}

function Lookup({ ids, add }: { ids: string[]; add: (id: string) => void }) {
  const { app } = useContext(Studio);
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [id, setId] = useState("");
  const [error, setError] = useState("");
  async function lookup() {
    const input = AudienceLookup.safeParse({ email: email.trim() });
    if (!input.success) return setError("Nhập đúng địa chỉ email.");
    setBusy(true);
    setError("");
    try {
      const result = await request(AudienceUser, "POST", base(app) + "audience/lookup", input.data);
      setId(result.userId);
    } catch (e) {
      setError(e instanceof ApiRequestError ? e.message : "Không tra được tài khoản.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-0 flex-1 basis-56">
          <Field title="Email đăng nhập">
            <Input
              autoComplete="off"
              disabled={busy}
              value={email}
              onChange={(e) => {
                setId("");
                setError("");
                setEmail(e.target.value);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void lookup();
                }
              }}
            />
          </Field>
        </div>
        <Button type="button" variant="outline" disabled={busy || !email.trim()} onClick={() => void lookup()}>
          {busy ? "Đang tra…" : "Tra mã"}
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      {id && (
        <div className={row}>
          <code className="break-all">{id}</code>
          {ids.includes(id) ? (
            <span>Đã có trong nhóm</span>
          ) : (
            <Button
              type="button"
              disabled={ids.length >= 100}
              onClick={() => {
                add(id);
                setId("");
                setEmail("");
              }}
            >
              Thêm vào nhóm
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

export function AudienceEditor({
  value,
  set,
  edit,
}: {
  value: StudioCatalog;
  set: (a: Audience) => void;
  edit: boolean;
}) {
  const a = value.audience;
  const selected = a?.mode === "selected";
  const ids = selected ? a.userIds : [];
  const update = (userIds: string[]) => set({ mode: "selected", userIds });
  return (
    <div className="min-w-0 space-y-3 border-y py-4">
      <Choice<Audience["mode"]>
        title="Phạm vi sử dụng AI"
        value={a?.mode ?? "all"}
        options={{ all: "Tất cả tài khoản đủ điều kiện", selected: "Chỉ nhóm thử" }}
        set={(mode) => (mode === "selected" ? update([]) : set({ mode }))}
      />
      {selected && (
        <>
          <p>
            Chỉ thành viên được tạo AI, mua Pro hoặc nạp thêm trong ứng dụng này. Mỗi người vẫn cần đủ quyền và credit.
            Đơn cũ và gia hạn vẫn được xử lý.
          </p>
          {edit && <Lookup ids={ids} add={(id) => update([...ids, id])} />}
          <p role="status" className="font-medium">
            {audienceLabel(value)} (tối đa 100)
          </p>
          {ids.length > 0 && (
            <ul className="divide-y">
              {ids.map((id) => (
                <li key={id} className="flex items-center justify-between gap-3 py-2">
                  <code className="min-w-0 select-all break-all">{id}</code>
                  {edit && (
                    <Button
                      type="button"
                      variant="outline"
                      aria-label={"Loại " + id}
                      onClick={() => update(ids.filter((v) => v !== id))}
                    >
                      Loại
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}
