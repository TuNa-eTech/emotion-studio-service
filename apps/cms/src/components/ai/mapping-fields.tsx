import {
  type CallStyle,
  callStyleInfo,
  callStyles,
  fitOptions,
  type ModelMapping,
  resolveMapping,
  standardMapping,
  type StudioModel,
  type StudioProvider,
} from "@app-hub/contracts";
import { Check, Choice, grid, Num } from "./shared";

/** Cách đổi lựa chọn của người dùng thành đúng dạng mà model này nhận. */
export function MappingFields({
  m,
  provider,
  patch,
}: {
  m: StudioModel;
  provider: StudioProvider;
  patch: (v: Partial<StudioModel>) => void;
}) {
  const styles = callStyles(m.capability);
  if ((provider !== "vilao" && provider !== "custom") || !styles.length) return null;
  const used = resolveMapping(provider, m.model, m.capability, m.mapping);
  // Model có bộ xử lý riêng vẫn cho chọn lại, vì người bán khác có thể mở cùng tên theo dạng khác.
  const builtIn = !resolveMapping(provider, m.model, m.capability);
  const video = m.capability === "video.generate.v1";
  const set = (mapping: ModelMapping | undefined) => {
    const fitted = fitOptions(provider, m, mapping);
    if (fitted) patch({ mapping, ...fitted });
  };
  const options: Partial<Record<CallStyle | "auto", string>> = {
    ...(builtIn && { auto: "Có sẵn cho model này" }),
    ...Object.fromEntries(styles.map((s) => [s, callStyleInfo[s].name])),
  };
  return (
    <section className="space-y-4">
      <div>
        <h4 className="font-semibold">Cách gọi</h4>
        <p className="text-sm text-muted-foreground">
          {used ? (
            <>
              Gửi tới <span className="font-mono">{callStyleInfo[used.style].path}</span>. Xem hướng dẫn của người bán,
              rồi chạy thử bên dưới để chắc chắn.
            </>
          ) : (
            "Dùng bộ xử lý viết theo tài liệu ViLao. Chỉ đổi khi người bán hướng dẫn cách khác."
          )}
        </p>
      </div>
      <div className={grid}>
        <Choice
          title="Dạng API"
          options={options}
          value={used?.style ?? "auto"}
          set={(style) =>
            set(
              style === "auto"
                ? undefined
                : { ...(used ?? standardMapping(m.capability)!), style, ...(style === "chat_image" && { size: "ratio", sendQuality: false }) },
            )
          }
        />
        {used && used.style !== "speech" && (
          <Choice
            title="Gửi kích thước"
            options={{
              pixels: "Số điểm ảnh, như " + (video ? "1280x720" : "1024x1024"),
              ratio: "Tỷ lệ, như " + (video ? "16:9" : "1:1"),
              none: "Không gửi, model tự quyết",
            }}
            value={used.size}
            set={(size) => set({ ...used, size })}
          />
        )}
        {used?.fixedDuration && (
          <Num
            title="Model luôn trả bao nhiêu giây"
            min={1}
            max={60}
            scale={1000}
            value={m.durationsMs[0] ?? null}
            set={(ms) => patch({ durationsMs: [ms] })}
          />
        )}
      </div>
      {used && used.style !== "speech" && (
        <div className="flex flex-wrap gap-x-6">
          {!video && (
            <Check
              title="Gửi mức chất lượng"
              value={used.sendQuality}
              set={(sendQuality) => set({ ...used, sendQuality })}
            />
          )}
          {video && (
            <Check
              title="Thời lượng cố định theo model"
              value={used.fixedDuration}
              set={(fixedDuration) => set({ ...used, fixedDuration })}
            />
          )}
        </div>
      )}
    </section>
  );
}
