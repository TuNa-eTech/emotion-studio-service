import type { PublishStatus } from "@app-hub/contracts";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";

export function PublishButton({
  status,
  onChange,
}: {
  status: PublishStatus;
  onChange: (status: PublishStatus) => Promise<unknown>;
}) {
  const next = status === "published" ? "draft" : "published";
  const mutation = useMutation({
    mutationFn: () => onChange(next),
    onSuccess: () => toast.success(next === "published" ? "Đã công bố" : "Đã gỡ xuống"),
    onError: (error) => toast.error(error.message),
  });
  return (
    <Button
      variant={next === "published" ? "default" : "outline"}
      disabled={mutation.isPending}
      onClick={() => mutation.mutate()}
    >
      {next === "published" ? "Công bố" : "Gỡ xuống"}
    </Button>
  );
}

export function DeleteButton({ what, onDelete }: { what: string; onDelete: () => Promise<unknown> }) {
  const mutation = useMutation({
    mutationFn: onDelete,
    onSuccess: () => toast.success(`Đã xóa ${what}`),
    onError: (error) => toast.error(error.message),
  });
  return (
    <Button
      variant="destructive"
      disabled={mutation.isPending}
      onClick={() => {
        if (window.confirm(`Xóa ${what}? Không khôi phục lại được.`)) mutation.mutate();
      }}
    >
      Xóa
    </Button>
  );
}
