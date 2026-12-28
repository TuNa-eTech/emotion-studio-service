import type { License } from "@app-hub/contracts";
import { useQuery } from "@tanstack/react-query";
import { useParams, useSearch } from "@tanstack/react-router";
import { ChartNoAxesCombined, Cpu, CreditCard, FileText, KeyRound, LayoutTemplate, Package } from "lucide-react";
import { appsQuery } from "./queries";

export const sections = {
  ai: {
    label: "Dịch vụ AI",
    to: "/apps/$app/ai",
    icon: Cpu,
    color: "bg-accent text-accent-foreground",
  },
  reports: {
    label: "Báo cáo AI",
    to: "/apps/$app/reports",
    icon: ChartNoAxesCombined,
    color: "bg-accent text-accent-foreground",
  },
  billing: { label: "Thanh toán", to: "/apps/$app/billing", icon: CreditCard, color: "bg-accent text-accent-foreground" },
  releases: {
    label: "Bản phát hành",
    to: "/apps/$app/releases",
    icon: Package,
    color: "bg-violet-100/80 text-violet-600 dark:bg-violet-400/15 dark:text-violet-300",
  },
  templates: {
    label: "Mẫu",
    to: "/apps/$app/templates",
    icon: LayoutTemplate,
    color: "bg-blue-100/70 text-blue-600 dark:bg-blue-400/15 dark:text-blue-300",
  },
  posts: {
    label: "Bài viết",
    to: "/apps/$app/posts",
    icon: FileText,
    color: "bg-orange-100/80 text-orange-700 dark:bg-orange-400/15 dark:text-orange-300",
  },
  licenses: {
    label: "License và credit",
    to: "/apps/$app/licenses",
    icon: KeyRound,
    color: "bg-teal-100/70 text-teal-700 dark:bg-teal-400/15 dark:text-teal-300",
  },
} as const;

export type SectionKey = keyof typeof sections;

export function useWorkspace() {
  const params = useParams({ strict: false });
  const search = useSearch({ strict: false });
  const { data: apps = [] } = useQuery(appsQuery);
  const slug = params.app ?? search.app;
  const current = slug ? apps.find((app) => app.slug === slug) : apps.length === 1 ? apps[0] : undefined;
  return { apps, current };
}

/** Cho phép tìm cả khi gõ tiếng Việt không dấu. */
export function normalizeSearch(value: string) {
  return value.trim().toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replaceAll("đ", "d");
}

export function licenseState(license: License) {
  if (license.status === "revoked") return "revoked";
  return license.expiresAt && Date.parse(license.expiresAt) <= Date.now() ? "expired" : "active";
}
