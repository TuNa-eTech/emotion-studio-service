import type { PublishStatus } from "@app-hub/contracts";
import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";

export function PageHeader({ title, meta, actions }: { title: string; meta?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex min-w-0 flex-wrap items-center gap-3">
        <h1 className="text-xl font-semibold">{title}</h1>
        {meta}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </header>
  );
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-4 border-t pt-6">
      <h2 className="font-medium">{title}</h2>
      {children}
    </section>
  );
}

export function StatusBadge({ status }: { status: PublishStatus }) {
  return status === "published" ? <Badge>Đã công bố</Badge> : <Badge variant="secondary">Bản nháp</Badge>;
}
