import type { App, PublishStatus } from "@app-hub/contracts";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link, Navigate } from "@tanstack/react-router";
import { ArrowUpRight, CalendarDays, ChevronRight, CodeXml, Copy, ListFilter, Plus } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { AddLicense, AddPost, AddRelease, AddTemplate } from "@/components/create";
import { StatusBadge } from "@/components/page";
import { EmptyState, LoadingState } from "@/components/states";
import { detailPaths, useContent } from "@/lib/content";
import { formatDate, formatDay } from "@/lib/format";
import { appsQuery, licensesQuery } from "@/lib/queries";
import { licenseState, type SectionKey, sections, useWorkspace } from "@/lib/workspace";

export const Route = createFileRoute("/")({
  loader: ({ context }) => context.queryClient.ensureQueryData(appsQuery),
  component: OverviewPage,
});

function OverviewPage() {
  const { current } = useWorkspace();
  if (!current) return <Navigate to="/apps" replace />;
  return <Overview key={current.id} app={current} />;
}

function Cover({ app }: { app: App }) {
  async function copySlug() {
    try {
      await navigator.clipboard.writeText(app.slug);
      toast.success("Đã sao chép slug");
    } catch {
      toast.error("Không thể sao chép. Hãy chọn slug để sao chép thủ công.");
    }
  }
  return (
    <header className="app-cover relative overflow-hidden rounded-2xl px-5 pt-6 pb-24 md:px-8 md:py-7">
      <div className="md:max-w-[55%]">
        <h1 className="text-[28px] leading-tight font-semibold tracking-[-0.04em] text-balance md:text-[34px]">
          {app.name}
        </h1>
        {app.tagline && <p className="mt-1.5 text-[15px] text-subtle">{app.tagline}</p>}
        <div className="mt-2.5 flex flex-wrap items-center gap-x-4 md:mt-5 gap-y-1 text-[13px] text-subtle">
          <span className="flex min-w-0 items-center gap-2">
            <CodeXml className="size-4" />
            <code className="text-[13px]">{app.slug}</code>
            <button
              aria-label="Sao chép slug"
              title="Sao chép slug"
              className="-mx-1 grid size-8 shrink-0 place-items-center rounded-md hover:bg-card/70"
              onClick={copySlug}
            >
              <Copy className="size-3.5" />
            </button>
          </span>
          <span className="hidden h-4 w-px bg-current/25 sm:block" />
          <span className="flex items-center gap-2">
            <CalendarDays className="size-4" />
            Tạo ngày {formatDay(app.createdAt)}
          </span>
        </div>
      </div>
    </header>
  );
}

interface MetricProps {
  app: string;
  type: SectionKey;
  count?: number;
  detail: string;
  limit?: number;
  error: boolean;
}

function Metric({ app, count, type, detail, limit, error }: MetricProps) {
  const { icon: Icon, label, color, to } = sections[type];
  const limited = limit !== undefined && count !== undefined && count >= limit;
  return (
    <Link
      to={to}
      params={{ app }}
      className="panel group block p-3 transition-colors sm:p-4 hover:border-primary/45 xl:p-5"
    >
      <div className="flex items-center gap-2 max-sm:flex-wrap">
        <span className={`grid size-9 shrink-0 place-items-center rounded-lg ${color}`}>
          <Icon className="size-[19px]" />
        </span>
        <span className="text-[13px] font-medium text-subtle max-sm:order-last max-sm:w-full xl:text-sm">{label}</span>
        <ArrowUpRight className="ml-auto size-4 text-muted-foreground/80 sm:max-xl:hidden group-hover:text-accent-foreground" />
      </div>
      <div className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-0 sm:mt-3 xl:gap-x-3">
        <span className="text-2xl leading-9 sm:text-[30px] font-semibold tracking-tight tabular-nums">
          {count ?? "–"}
          {limited && "+"}
        </span>
        <span className="text-xs text-muted-foreground sm:text-[13px]">
          {error ? "Lỗi tải dữ liệu" : limited ? `Hiện ${limit} mục` : count === undefined ? "Đang tải…" : detail}
        </span>
      </div>
    </Link>
  );
}

const actions = [
  { type: "releases", label: "Tạo phiên bản", Create: AddRelease },
  { type: "templates", label: "Tạo mẫu", Create: AddTemplate },
  { type: "posts", label: "Viết bài mới", Create: AddPost },
  { type: "licenses", label: "Cấp license", Create: AddLicense },
] as const;

function QuickActions({ app }: { app: string }) {
  return (
    <section className="panel h-fit px-4 pt-4 pb-3 max-lg:-order-1 sm:px-6 lg:pt-5 lg:pb-2">
      <h2 className="section-title mb-2">Thao tác nhanh</h2>
      <div className="grid grid-cols-2 gap-x-3 gap-y-1 md:grid-cols-4 lg:block lg:divide-y">
        {actions.map(({ label, type, Create }) => {
          const { icon: Icon } = sections[type];
          return (
            <Create
              key={type}
              app={app}
              trigger={
                <button className="group flex w-full items-center gap-2 py-1 text-left text-[13px] font-medium lg:gap-3 lg:py-4 lg:text-sm transition-colors hover:text-accent-foreground">
                  <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted lg:size-9 text-subtle group-hover:bg-accent group-hover:text-accent-foreground">
                    <Icon className="size-[18px]" />
                  </span>
                  {label}
                  <Plus className="ml-auto hidden size-4 text-muted-foreground group-hover:text-accent-foreground lg:block" />
                </button>
              }
            />
          );
        })}
      </div>
    </section>
  );
}

function Recent({
  app,
  items,
  pending,
  error,
}: { app: string } & Pick<ReturnType<typeof useContent>, "items" | "pending" | "error">) {
  const [filter, setFilter] = useState("");
  const visible = items.filter((item) => !filter || item.status === filter).slice(0, 5);
  return (
    <section className="panel overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-4 sm:px-6">
        <h2 className="section-title">Nội dung gần đây</h2>
        <div className="relative">
          <ListFilter className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-muted-foreground" />
          <select
            aria-label="Lọc nội dung gần đây"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            className="h-9 appearance-none rounded-lg border bg-card pr-3 pl-8 text-[13px] font-medium text-subtle [field-sizing:content] hover:bg-muted"
          >
            <option value="">Tất cả</option>
            <option value="draft">Bản nháp</option>
            <option value="published">Đã công bố</option>
          </select>
        </div>
      </div>
      {error && (
        <p role="alert" className="px-5 pt-4 text-destructive">
          Không tải được một số nội dung.
        </p>
      )}
      {pending ? (
        <LoadingState />
      ) : !visible.length ? (
        <EmptyState>{filter ? "Không có nội dung ở trạng thái này." : "Chưa có nội dung nào."}</EmptyState>
      ) : (
        <ul className="divide-y">
          {visible.map(({ id, title, category, type, date, status }) => {
            const { icon: Icon, color, label } = sections[type];
            return (
              <li key={id}>
                <Link
                  to={detailPaths[type]}
                  params={{ app, id }}
                  className="flex items-center gap-3 px-4 py-3.5 transition-colors hover:bg-muted/65 focus-visible:-outline-offset-2 sm:px-6"
                >
                  <span className={`grid size-9 shrink-0 place-items-center rounded-lg max-[360px]:hidden ${color}`}>
                    <Icon className="size-[18px]" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="line-clamp-2 font-medium sm:truncate" title={title}>
                      {title}
                    </p>
                    <p className="mt-0.5 truncate text-xs text-muted-foreground">
                      <span className="hidden sm:inline">
                        {label} / {category}
                      </span>
                      <time className="sm:hidden" dateTime={date}>
                        {formatDay(date)}
                      </time>
                    </p>
                  </div>
                  <div className="flex shrink-0 justify-start sm:w-27">
                    <StatusBadge status={status} />
                  </div>
                  <time
                    className="hidden w-24 text-center text-[13px] text-muted-foreground tabular-nums sm:block"
                    dateTime={date}
                    title={formatDate(date)}
                  >
                    {formatDay(date)}
                  </time>
                  <ChevronRight className="hidden size-4 text-muted-foreground sm:block" />
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function published(items?: { status: PublishStatus }[]) {
  return `${items?.filter((item) => item.status === "published").length ?? 0} đã công bố`;
}

function Overview({ app }: { app: App }) {
  const content = useContent(app.slug);
  const { releases, templates, posts } = content;
  const licenses = useQuery(licensesQuery(app.slug));
  const active = licenses.data?.filter((license) => licenseState(license) === "active").length;
  return (
    <div className="space-y-5 xl:space-y-6">
      <Cover app={app} />
      <section className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:gap-5" aria-label="Tổng quan ứng dụng">
        <Metric
          app={app.slug}
          type="releases"
          count={releases.data?.length}
          detail={published(releases.data)}
          limit={50}
          error={releases.isError}
        />
        <Metric
          app={app.slug}
          type="templates"
          count={templates.data?.length}
          detail={published(templates.data)}
          error={templates.isError}
        />
        <Metric
          app={app.slug}
          type="posts"
          count={posts.data?.length}
          detail={published(posts.data)}
          error={posts.isError}
        />
        <Metric
          app={app.slug}
          type="licenses"
          count={licenses.data?.length}
          detail={`${active ?? 0} đang dùng`}
          limit={200}
          error={licenses.isError}
        />
      </section>
      <div className="grid gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(16rem,1fr)] xl:gap-6">
        <Recent app={app.slug} items={content.items} pending={content.pending} error={content.error} />
        <QuickActions app={app.slug} />
      </div>
    </div>
  );
}
