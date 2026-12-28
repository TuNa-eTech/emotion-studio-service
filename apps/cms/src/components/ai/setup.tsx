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
  if (!connections || !approvals || !catalog || !safety) return null;
  const live = catalog.published?.settings.value;
  const models = (catalog.settings.value as StudioCatalog).models.filter((m) => m.enabled);
  const simulated = (id: string) => connections.find((c) => c.id === id)?.provider === "simulated";
  const steps = [
    { tab: "connections", name: "Kết nối nhà cung cấp", done: connections.some((c) => c.enabled) },
    { tab: "catalog", name: "Thêm model và mục đích", done: models.length > 0 },
    { tab: "catalog", name: "Nhập giá", done: models.length > 0 && models.every(isPriced) },
    {
      tab: "catalog",
      name: "Duyệt model",
      done: models.length > 0 && models.every((m) => simulated(m.providerAccountId) || isApproved(approvals, m)),
    },
    { tab: "catalog", name: "Bật và công bố", done: !!live?.enabled && !catalog.draft },
    { tab: "safety", name: "Đặt ngân sách ngày", done: !safety.paused && safety.dailyMicros > 0 },
  ] as const;
  return <SetupSteps steps={steps} />;
}
export function SetupSteps({
  steps,
  product = "AI",
}: {
  steps: ReadonlyArray<{ name: string; tab: "agent" | "catalog" | "connections" | "safety"; done: boolean }>;
  product?: string;
}) {
  const { app } = useContext(Studio);
  const left = steps.filter((s) => !s.done).length;
  return (
    <section aria-label="Các bước mở AI" className="panel space-y-3 p-5">
      <p className="font-medium">
        {left ? `Còn ${left} bước để app dùng được ${product}` : "Đã đủ các bước, app dùng được " + product}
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
    </section>
  );
}
