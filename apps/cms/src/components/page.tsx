import type { PublishStatus } from "@app-hub/contracts";
import { CircleCheck, FilePenLine, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

interface PageHeaderProps {
  title: string;
  meta?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
}

export function PageHeader({ title, meta, description, actions }: PageHeaderProps) {
  return (
    <header className="flex flex-wrap items-center justify-between gap-4">
      <div className="min-w-0 flex-auto basis-60 space-y-1.5">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-semibold tracking-tight sm:text-[28px] sm:leading-9">{title}</h1>
          {meta}
        </div>
        {description && <p className="max-w-2xl leading-relaxed text-muted-foreground">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </header>
  );
}

export function Section({ title, icon: Icon, children }: { title: string; icon?: LucideIcon; children: ReactNode }) {
  return (
    <section className="panel space-y-5 p-5 sm:p-6">
      <h2 className="section-title flex items-center gap-2.5">
        {Icon && <Icon className="size-5 text-accent-foreground" />}
        {title}
      </h2>
      {children}
    </section>
  );
}

export function Status({ active, children }: { active: boolean; children: ReactNode }) {
  return (
    <Badge
      variant="secondary"
      className={cn(
        "h-6 gap-1.5 px-2.5",
        active ? "bg-emerald-50 text-emerald-800 dark:bg-emerald-400/10 dark:text-emerald-300" : "bg-muted text-subtle",
      )}
    >
      {children}
    </Badge>
  );
}

export function StatusBadge({ status }: { status: PublishStatus }) {
  return status === "published" ? (
    <Status active>
      <CircleCheck />
      Đã công bố
    </Status>
  ) : (
    <Status active={false}>
      <FilePenLine />
      Bản nháp
    </Status>
  );
}
