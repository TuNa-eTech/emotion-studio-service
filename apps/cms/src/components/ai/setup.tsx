import {
  Connection,
  mappingKey,
  MediaSafety,
  ModelApproval,
  StudioState,
  type StudioCatalog,
  type StudioModel,
} from "@app-hub/contracts";
import { Link } from "@tanstack/react-router";
import { CircleCheck, Circle } from "lucide-react";
import { useContext } from "react";
import { z } from "zod";
import { Studio, useRead } from "./shared";
import { audienceLabel } from "./audience-label";
import { connectionProblem, publishProblems } from "./agent-rules";

export const operations: Record<StudioModel["capability"], string> = {
  "image.generate.v1": "Tạo ảnh",
  "image.edit.v1": "Sửa ảnh",
  "video.generate.v1": "Tạo video",
  "video.edit.v1": "Sửa video",
  "video.extend.v1": "Nối video",
  "speech.generate.v1": "Lời đọc",
  "dialogue.generate.v1": "Hội thoại",
  "sound.generate.v1": "Âm thanh",
  "music.generate.v1": "Nhạc",
};

export const useConnections = (app: string) => useRead(app, "connections", z.array(Connection));
export const useApprovals = (app: string) => useRead(app, "approvals", z.array(ModelApproval));
export const useAgent = (app: string) => useRead(app, "settings/agent", StudioState);
export const useTrial = (app: string) => useRead(app, "settings/trial", StudioState);
export const useCatalog = (app: string) => useRead(app, "settings/catalog", StudioState);

export const isApproved = (
  approvals: ModelApproval[],
  m: Pick<StudioModel, "providerAccountId" | "model" | "capability" | "mapping">,
) =>
  approvals.some(
    (a) =>
      a.providerAccountId === m.providerAccountId &&
      a.model === m.model &&
      a.capability === m.capability &&
      a.mapping === mappingKey(m.mapping),
  );
export const isPriced = (m: StudioModel) => m.price.manualCredits !== null || m.price.costMicros !== null;

/** Các việc còn thiếu trước khi app dùng được AI, theo đúng thứ tự cần làm. */
export function Checklist() {
  const { app } = useContext(Studio);
  const connections = useConnections(app).data;
  const approvals = useApprovals(app).data;
  const catalog = useCatalog(app).data;
  const safety = useRead(app, "safety", MediaSafety).data;
  const agent = useAgent(app).data;
  const live = catalog?.published?.settings;
  const settings = agent?.published?.settings;
  const current = settings?.scope === "agent" ? settings.value : undefined;
  const media = live?.scope === "catalog" ? live.value : undefined;
  const models = (catalog?.settings.value as StudioCatalog | undefined)?.models.filter((m) => m.enabled) ?? [];
  if (!connections || !approvals) return <p role="status">Chưa đủ dữ liệu kiểm tra kết nối và phê duyệt.</p>;
  const simulated = (id: string) => connections.find((c) => c.id === id)?.provider === "simulated";
  const steps =
    catalog && safety
      ? ([
          { tab: "connections", name: "Kết nối nhà cung cấp", done: connections.some((c) => c.enabled) },
          { tab: "catalog", name: "Thêm model và mục đích", done: models.length > 0 },
          { tab: "catalog", name: "Nhập giá", done: models.length > 0 && models.every(isPriced) },
          {
            tab: "catalog",
            name: "Duyệt model",
            done: models.length > 0 && models.every((m) => simulated(m.providerAccountId) || isApproved(approvals, m)),
          },
          { tab: "catalog", name: "Bật và công bố", done: !!media?.enabled && !catalog.draft },
          { tab: "safety", name: "Đặt ngân sách ngày", done: !safety.paused && safety.dailyMicros > 0 },
        ] as const)
      : null;
  const problems = current ? publishProblems(current, connections, approvals) : [];
  return (
    <div className="grid gap-3 lg:grid-cols-2">
      {steps ? (
        <SetupSteps steps={steps} product="Ảnh, video và lời đọc">
          <p>
            {media?.enabled ? "Đã công bố · Đang bật" : media ? "Đã tắt" : "Chưa công bố"}
            {catalog?.draft && " · Có bản nháp"}
            {media && " · " + audienceLabel(media, "catalog")}
          </p>
          {(safety?.paused || !safety?.dailyMicros) && <p>Media đang dừng hoặc chưa có ngân sách ngày.</p>}
        </SetupSteps>
      ) : (
        <p role="status">Chưa đủ dữ liệu kiểm tra media.</p>
      )}
      <section className="panel space-y-3 p-5">
        <Link
          className="font-medium underline underline-offset-4"
          to="/apps/$app/ai"
          params={{ app }}
          search={{ tab: "agent" }}
        >
          Emotion · AI viết code / Chat
        </Link>
        <p>
          {!agent
            ? "Chưa tải được cấu hình Emotion"
            : current?.enabled
              ? "Đã công bố · Đang bật"
              : current
                ? "Đã tắt"
                : "Chưa công bố"}
          {agent?.draft && " · Có bản nháp"}
        </p>
        {current?.enabled ? (
          <>
            <p>
              {current.models.filter((m) => m.enabled).length} model bật · {audienceLabel(current, "agent")}
            </p>
            {problems.length ? (
              <p role="status">{problems.join(" ")}</p>
            ) : (
              <p>Máy chủ kiểm tra quyền, ngân sách còn lại và credit của từng tài khoản khi gửi tin.</p>
            )}
          </>
        ) : (
          <p>
            {connections.some((c) => !connectionProblem(c))
              ? "Có kết nối phù hợp. Kiểm tra công cụ, giá và phạm vi trong Emotion."
              : "Cần một kết nối hỗ trợ trò chuyện."}
          </p>
        )}
      </section>
    </div>
  );
}
export function SetupSteps({
  steps,
  product = "AI",
  children,
}: {
  steps: ReadonlyArray<{ name: string; tab: "agent" | "catalog" | "connections" | "safety"; done: boolean }>;
  product?: string;
  children?: React.ReactNode;
}) {
  const { app } = useContext(Studio);
  const left = steps.filter((s) => !s.done).length;
  return (
    <section aria-label={"Các bước mở " + product} className="panel space-y-3 p-5">
      <p className="font-medium">
        {product} · {left ? `Còn ${left} bước thiết lập` : "Đã đủ các bước thiết lập"}
      </p>
      <ol className="flex flex-wrap gap-x-5 gap-y-2">
        {steps.map((s) => (
          <li key={s.name}>
            <Link
              to="/apps/$app/ai"
              params={{ app }}
              search={{ tab: s.tab }}
              className={
                "flex min-h-8 items-center gap-2 underline-offset-4 hover:underline " +
                (s.done ? "text-muted-foreground" : "")
              }
            >
              {s.done ? (
                <CircleCheck aria-hidden className="size-4 text-emerald-700 dark:text-emerald-300" />
              ) : (
                <Circle aria-hidden className="size-4 text-muted-foreground" />
              )}
              {s.name}
              <span className="sr-only">{s.done ? "đã xong" : "chưa xong"}</span>
            </Link>
          </li>
        ))}
      </ol>
      {children}
    </section>
  );
}
