import { providerInfo, type Connection } from "@app-hub/contracts";
import { Link } from "@tanstack/react-router";
import { useContext, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { connectionProblem } from "./agent-rules";
import { Field, row, Studio } from "./shared";

export function AddAgent({
  initial,
  accounts,
  add,
  close,
}: {
  initial?: string;
  accounts: Connection[];
  add: (account: Connection) => void;
  close: () => void;
}) {
  const { app } = useContext(Studio);
  const [id, pick] = useState(initial ?? "");
  const account = accounts.find((a) => a.id === id);
  const available = accounts.filter((a) => !connectionProblem(a));
  const problem = connectionProblem(account);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>("select, button:not(:disabled)")?.focus();
    ref.current?.scrollIntoView({ block: "center" });
  }, [initial]);
  return (
    <div ref={ref} className="space-y-3 rounded-xl border border-input p-4">
      <h3 className="font-semibold">Thêm model Emotion</h3>
      {id && problem && <p role="alert">{problem}</p>}
      {available.length ? (
        <>
          <Field title={account && !problem ? "Đang dùng kết nối" : "Chọn kết nối cho Emotion"}>
            <NativeSelect
              className="w-full sm:max-w-md"
              value={problem ? "" : id}
              onChange={(e) => pick(e.target.value)}
            >
              <option value="">Chọn kết nối</option>
              {available.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label} ({providerInfo[c.provider].name})
                </option>
              ))}
            </NativeSelect>
          </Field>
          <p>Chọn kết nối khác trong danh sách nếu cần. Bước này chỉ thêm một dòng để sửa, chưa lưu hay gọi model.</p>
        </>
      ) : (
        <p>
          Chưa có kết nối trò chuyện đang bật.{" "}
          <Link to="/apps/$app/ai" params={{ app }} search={{ tab: "connections" }} className="underline">
            Kiểm tra kết nối
          </Link>
        </p>
      )}
      <div className={row}>
        <Button
          type="button"
          disabled={!!problem}
          onClick={() => {
            if (account && !problem) add(account);
          }}
        >
          Thêm vào bản nháp
        </Button>
        <Button type="button" variant="ghost" onClick={close}>
          Hủy
        </Button>
      </div>
    </div>
  );
}
