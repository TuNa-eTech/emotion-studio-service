import { Link, useRouter, type ErrorComponentProps } from "@tanstack/react-router";
import { CircleAlert, FolderOpen, LoaderCircle, type LucideIcon, RefreshCw } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";

export function LoadingState() {
  return (
    <p role="status" className="flex items-center justify-center gap-2 py-16 text-muted-foreground">
      <LoaderCircle className="size-5 motion-safe:animate-spin" /> Đang tải…
    </p>
  );
}

export function ErrorState({ error }: ErrorComponentProps) {
  const router = useRouter();
  return (
    <div role="alert" className="panel flex flex-col items-center gap-3 px-5 py-14 text-center">
      <CircleAlert className="size-7 text-destructive" />
      <p className="section-title">Không tải được trang này</p>
      <p className="text-muted-foreground">{error instanceof Error ? error.message : "Lỗi không rõ"}</p>
      <Button variant="outline" onClick={() => void router.invalidate()}>
        <RefreshCw /> Thử lại
      </Button>
    </div>
  );
}

export function NotFoundState() {
  return (
    <EmptyState>
      Không tìm thấy trang này.
      <Link className="block pt-3 text-accent-foreground underline" to="/">
        Về trang tổng quan
      </Link>
    </EmptyState>
  );
}

export function EmptyState({ children, icon: Icon = FolderOpen }: { children: ReactNode; icon?: LucideIcon }) {
  return (
    <div className="flex flex-col items-center gap-3 px-4 py-12 text-center text-muted-foreground">
      <span className="grid size-12 place-items-center rounded-xl bg-muted">
        <Icon className="size-6" />
      </span>
      <div className="max-w-md leading-relaxed">{children}</div>
    </div>
  );
}
