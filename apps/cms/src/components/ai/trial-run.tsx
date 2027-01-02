import {
  type AiRequest,
  CheckTrial,
  type Connection,
  RunTrial,
  type StudioModel,
  TRIAL_IMAGE_BYTES,
  TrialResult,
} from "@app-hub/contracts";
import { useContext, useEffect, useRef, useState } from "react";
import { Status } from "@/components/page";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { request as call } from "@/lib/api";
import { priceSummary } from "./price";
import { operations } from "./setup";
import { base, Choice, Field, grid, row, Studio, useAction } from "./shared";

const seconds = (ms: number) => (ms / 1000).toLocaleString("vi-VN", { maximumFractionDigits: 1 }) + " giây";
const choices = <T extends string | number>(values: T[], label: (v: T) => string = String) =>
  Object.fromEntries(values.map((v) => [String(v), label(v)]));

async function encode(file: File) {
  const url = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("Không đọc được ảnh"));
    reader.readAsDataURL(file);
  });
  return url.slice(url.indexOf(",") + 1);
}

function Output({ result }: { result: TrialResult }) {
  const { app } = useContext(Studio);
  return result.files.map((f) => {
    const src = `/api${base(app)}trials/${result.id}/files/${f.index}`;
    const kind = f.mimeType.split("/")[0];
    return (
      <figure key={f.index} className="space-y-2">
        {kind === "image" ? (
          <img src={src} alt="Ảnh chạy thử" className="max-h-80 max-w-full rounded-lg border" />
        ) : kind === "video" ? (
          <video src={src} controls className="max-h-80 max-w-full rounded-lg border" />
        ) : (
          <audio src={src} controls className="max-w-full" />
        )}
        <figcaption className="text-sm text-muted-foreground">
          {[f.width > 0 && f.width + "x" + f.height, f.durationMs !== null && seconds(f.durationMs), f.mimeType]
            .filter(Boolean)
            .join(", ")}
        </figcaption>
      </figure>
    );
  });
}

/** Gọi thật một lần bằng cấu hình đang soạn, trước khi duyệt cho người dùng. */
export function TrialRun({
  m,
  account,
  patch,
}: {
  m: StudioModel;
  account?: Connection;
  patch?: (v: Partial<StudioModel>) => void;
}) {
  const { app, roles } = useContext(Studio);
  const { run, busy, feedback } = useAction();
  const speech = m.capability === "speech.generate.v1";
  const video = m.capability === "video.generate.v1";
  const edit = m.capability === "image.edit.v1";
  const [text, write] = useState(speech ? "Xin chào, đây là giọng đọc thử." : "Một chiếc cốc gốm trên bàn gỗ, ánh sáng buổi sáng");
  const [voice, setVoice] = useState("alloy");
  const [ratio, setRatio] = useState(m.aspectRatios[0]);
  const [resolution, setResolution] = useState(m.resolutions[0]);
  const [duration, setDuration] = useState(m.durationsMs[0]);
  const picture = useRef<HTMLInputElement>(null);
  const [sent, setSent] = useState<AiRequest>();
  const [result, show] = useState<TrialResult>();
  const target = { providerAccountId: m.providerAccountId, model: m.model, mapping: m.mapping };
  const check = async () => {
    if (!result?.externalId || !sent) return;
    show(
      await call(
        TrialResult,
        "POST",
        base(app) + "trials/" + result.id + "/check",
        CheckTrial.parse({ ...target, request: sent, externalId: result.externalId }),
      ),
    );
  };
  useEffect(() => {
    if (result?.status !== "waiting") return;
    const timer = setTimeout(() => void run(check), 15_000);
    return () => clearTimeout(timer);
    // Mỗi lần nhận kết quả mới thì hẹn lại một lượt.
    // oxlint-disable-next-line react/exhaustive-deps
  }, [result]);
  if (!account || !roles.includes("publish") || !(speech || video || m.capability.startsWith("image."))) return null;
  const submit = () =>
    void run(
      async () => {
        const file = picture.current?.files?.[0];
        if (edit && !file) throw new Error("missing");
        const request = (
          speech
            ? { capability: m.capability, input: { text, voice } }
            : {
                capability: m.capability,
                input: {
                  prompt: text,
                  quality: m.quality,
                  ...(ratio && { aspectRatio: ratio }),
                  ...(resolution && { resolution }),
                  ...(video && { durationMs: duration }),
                },
              }
        ) as AiRequest;
        const body = RunTrial.parse({
          ...target,
          request,
          reason: "Chạy thử trong CMS",
          ...(edit && file && { image: await encode(file) }),
        });
        setSent(request);
        show(undefined);
        show(await call(TrialResult, "POST", base(app) + "trials", body));
      },
      "",
      "Gọi thật " + m.model + " một lần qua " + account.label + "? " +
        (account.provider === "simulated" ? "Kết nối mô phỏng không tính phí." : "Nhà cung cấp sẽ tính phí (" + priceSummary(m.price) + ")."),
    );
  const actual = result?.files[0]?.durationMs;
  const other = video && actual && duration && Math.abs(actual - duration) > 1000 && !m.mapping?.fixedDuration;
  const shape = result?.files[0];
  const asked = sent && "aspectRatio" in sent.input ? sent.input.aspectRatio : undefined;
  const [across, down] = asked?.split(":").map(Number) ?? [];
  const skewed =
    !video && !!shape?.height && !!across && !!down && Math.abs(shape.width / shape.height / (across / down) - 1) > 0.05;
  const fixed = other ? Math.round(actual / 1000) * 1000 : 0;
  return (
    <details className="rounded-lg border p-4">
      <summary>Chạy thử {operations[m.capability].toLowerCase()} (tính phí thật)</summary>
      <div className="space-y-4 pt-2">
        <p className="text-sm text-muted-foreground">
          Gọi model một lần bằng cấu hình đang soạn, chưa cần lưu hay duyệt. Chi phí tính vào tài khoản nhà cung cấp,
          không trừ credit của ai và không tính vào ngân sách ngày.
        </p>
        <Field title={speech ? "Văn bản đọc thử" : "Mô tả thử"}>
          <Input
            maxLength={1000}
            autoComplete="off"
            value={text}
            onChange={(e) => write(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.preventDefault();
            }}
          />
        </Field>
        <div className={grid}>
          {speech && (
            <Choice
              title="Giọng đọc thử"
              options={choices(["alloy", "echo", "nova"])}
              value={voice}
              set={(v) => {
                setVoice(v);
                show(undefined);
              }}
            />
          )}
          {edit && (
            <Field title={"Ảnh cần sửa (PNG hoặc JPEG, tối đa " + TRIAL_IMAGE_BYTES / 1024 / 1024 + " MB)"}>
              <Input ref={picture} type="file" accept="image/png,image/jpeg" />
            </Field>
          )}
          {m.aspectRatios.length > 0 && (
            <Choice title="Tỷ lệ thử" options={choices(m.aspectRatios)} value={ratio ?? ""} set={setRatio} />
          )}
          {m.resolutions.length > 0 && (
            <Choice title="Độ phân giải thử" options={choices(m.resolutions)} value={resolution ?? ""} set={setResolution} />
          )}
          {video && m.durationsMs.length > 1 && (
            <Choice
              title="Thời lượng thử"
              options={choices(m.durationsMs, seconds)}
              value={String(duration)}
              set={(v) => setDuration(Number(v))}
            />
          )}
        </div>
        <div className={row}>
          <Button type="button" variant="outline" disabled={busy || !m.model || !text.trim()} onClick={submit}>
            Chạy thử một lần
          </Button>
          {feedback}
        </div>
        {result && (
          <div role="status" className="space-y-3 border-t pt-4">
            <Status active={result.status === "passed"}>
              {result.status === "passed" ? "App nhận được kết quả này" : result.status === "waiting" ? "Đang tạo" : "Chưa đạt"}
            </Status>
            {result.problem && <p>{result.problem}</p>}
            {speech && account.provider === "vilao" && result.httpStatus === 403 && (
              <p>Chọn tên model giọng đọc đã đăng ký trực tiếp trên khóa ViLao. Tên nhóm có thể xuất hiện trong danh sách dù khóa chưa có quyền gọi.</p>
            )}
            {result.status === "waiting" && (
              <p>Video có thể mất tới 20 phút. Giữ trang này mở, CMS tự kiểm tra mỗi 15 giây.</p>
            )}
            {skewed && (
              <p>
                Đã yêu cầu tỷ lệ {asked} nhưng ảnh trả về {shape.width}x{shape.height}. App vẫn nhận ảnh này. Nếu cần đúng
                tỷ lệ, đổi mục Gửi kích thước.
              </p>
            )}
            {fixed > 0 && patch && (
              <p>
                Đã yêu cầu {seconds(duration!)} nhưng model trả {seconds(actual!)}.{" "}
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    patch({
                      durationsMs: [fixed],
                      mapping: {
                        ...(m.mapping ?? { style: "videos", size: "pixels", sendQuality: false }),
                        fixedDuration: true,
                      },
                    })
                  }
                >
                  Đặt cố định {seconds(fixed)}
                </Button>
              </p>
            )}
            <Output result={result} />
            {result.externalId && video && (
              <div className={row}>
                <span className="text-sm text-muted-foreground">
                  Mã video <span className="font-mono">{result.externalId}</span>
                </span>
                {result.status !== "passed" && (
                  <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void run(check)}>
                    Kiểm tra lại, không tính phí
                  </Button>
                )}
              </div>
            )}
            {(result.response || result.httpStatus !== null) && (
              <details>
                <summary>Phản hồi của nhà cung cấp{result.httpStatus !== null && " (HTTP " + result.httpStatus + ")"}</summary>
                <pre className="max-h-72 overflow-auto rounded-lg bg-muted p-3 font-mono text-xs whitespace-pre-wrap break-all">
                  {result.response ?? "Không có nội dung chữ."}
                </pre>
              </details>
            )}
          </div>
        )}
      </div>
    </details>
  );
}
