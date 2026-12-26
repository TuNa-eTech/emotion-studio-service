import type { PublishStatus } from "@app-hub/contracts";
import { useMutation } from "@tanstack/react-query";
import { ArrowDownToLine, LoaderCircle, Send, Trash2 } from "lucide-react";
import { AlertDialog } from "radix-ui";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";

export function PublishButton({
  status,
  onChange,
  disabled,
}: {
  status: PublishStatus;
  onChange: (status: PublishStatus) => Promise<unknown>;
  disabled?: boolean;
}) {
  const next = status === "published" ? "draft" : "published";
  const mutation = useMutation({
    mutationFn: () => onChange(next),
    onSuccess: () => toast.success(next === "published" ? "Đã công bố" : "Đã gỡ xuống"),
    onError: (error) => toast.error(error.message),
  });
  const Icon = next === "published" ? Send : ArrowDownToLine;
  return (
    <Button
      variant={next === "published" ? "default" : "outline"}
      disabled={disabled || mutation.isPending}
      onClick={() => mutation.mutate()}
    >
      {mutation.isPending ? <LoaderCircle className="motion-safe:animate-spin" /> : <Icon />}
      {next === "published" ? "Công bố" : "Gỡ xuống"}
    </Button>
  );
}

interface ConfirmActionProps {
  title: string;
  description: string;
  label: string;
  disabled: boolean;
  onConfirm: () => void;
  destructive?: boolean;
}

export function ConfirmAction({ title, description, label, disabled, onConfirm, destructive }: ConfirmActionProps) {
  return (
    <AlertDialog.Root>
      <AlertDialog.Trigger asChild>
        <Button
          variant={destructive ? "destructive" : "outline"}
          size={destructive ? "default" : "sm"}
          disabled={disabled}
        >
          {destructive && <Trash2 />}
          {label}
        </Button>
      </AlertDialog.Trigger>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="overlay" />
        <AlertDialog.Content className="modal max-w-md">
          <AlertDialog.Title className="text-lg font-semibold wrap-anywhere">{title}</AlertDialog.Title>
          <AlertDialog.Description className="mt-2 text-muted-foreground">{description}</AlertDialog.Description>
          <div className="mt-6 flex justify-end gap-2">
            <AlertDialog.Cancel asChild>
              <Button variant="outline">Hủy</Button>
            </AlertDialog.Cancel>
            <AlertDialog.Action asChild>
              <Button variant="destructive" onClick={onConfirm}>
                {label}
              </Button>
            </AlertDialog.Action>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}

export function DeleteButton({ what, onDelete }: { what: string; onDelete: () => Promise<unknown> }) {
  const mutation = useMutation({
    mutationFn: onDelete,
    onSuccess: () => toast.success(`Đã xóa ${what}`),
    onError: (error) => toast.error(error.message),
  });
  return (
    <ConfirmAction
      title={`Xóa ${what}?`}
      description="Sau khi xóa, bạn sẽ không thể khôi phục nội dung này."
      label="Xóa"
      disabled={mutation.isPending}
      onConfirm={() => mutation.mutate()}
      destructive
    />
  );
}
