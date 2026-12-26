import type { PublishStatus } from "@app-hub/contracts";
import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { postQueries, releaseQueries, templateQueries } from "./queries";
import { CHANNEL_LABELS, POST_KIND_LABELS } from "./labels";

interface ContentItem {
  id: string;
  title: string;
  category: string;
  type: "releases" | "templates" | "posts";
  date: string;
  status: PublishStatus;
}

export const detailPaths = {
  releases: "/apps/$app/releases/$id",
  templates: "/apps/$app/templates/$id",
  posts: "/apps/$app/posts/$id",
} as const;

export function useContent(app: string) {
  const releases = useQuery({ ...releaseQueries.list(app), enabled: Boolean(app) });
  const templates = useQuery({ ...templateQueries.list(app), enabled: Boolean(app) });
  const posts = useQuery({ ...postQueries.list(app), enabled: Boolean(app) });
  const items = useMemo(() => {
    const all: ContentItem[] = [
      // API không trả ngày sửa phiên bản. Dùng mốc công bố hoặc ngày tạo với bản nháp.
      ...(releases.data ?? []).map((r) => ({
        type: "releases" as const,
        id: r.id,
        title: `Phiên bản ${r.version}`,
        date: r.publishedAt ?? r.createdAt,
        category: CHANNEL_LABELS[r.channel],
        status: r.status,
      })),
      ...(templates.data ?? []).map((t) => ({
        type: "templates" as const,
        id: t.id,
        title: t.name,
        date: t.updatedAt,
        category: t.category,
        status: t.status,
      })),
      ...(posts.data ?? []).map((p) => ({
        type: "posts" as const,
        id: p.id,
        title: p.title,
        date: p.updatedAt,
        category: POST_KIND_LABELS[p.kind],
        status: p.status,
      })),
    ];
    return all.sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
  }, [releases.data, templates.data, posts.data]);
  return {
    items,
    releases,
    templates,
    posts,
    pending: Boolean(app) && (releases.isPending || templates.isPending || posts.isPending),
    error: releases.isError || templates.isError || posts.isError,
  };
}
