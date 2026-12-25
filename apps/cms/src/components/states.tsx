import type { ErrorComponentProps } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";

export function LoadingState() {
  return <p className="py-10 text-sm text-muted-foreground">Đang tải…</p>;
}

export function ErrorState({ error, reset }: ErrorComponentProps) {
  return (
    <div role="alert" className="space-y-3 py-10">
      <p className="font-medium">Không tải được trang này</p>
      <p className="text-sm text-muted-foreground">{error instanceof Error ? error.message : "Lỗi không rõ"}</p>
      <Button variant="outline" onClick={reset}>
        Thử lại
      </Button>
    </div>
  );
}

export function NotFoundState() {
  return <p className="py-10 text-sm text-muted-foreground">Không có trang này.</p>;
}

export function EmptyState({ children }: { children: string }) {
  return <p className="rounded-lg border border-dashed p-6 text-sm text-muted-foreground">{children}</p>;
}
