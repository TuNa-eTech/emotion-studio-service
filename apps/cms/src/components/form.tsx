import { useBlocker } from "@tanstack/react-router";
import { LoaderCircle, Plus, X } from "lucide-react";
import { Dialog } from "radix-ui";
import { type ComponentProps, createContext, type ReactElement, type ReactNode, use, useId, useState } from "react";
import type { z } from "zod";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";

const FieldErrors = createContext<Record<string, string>>({});

export function useEditor() {
  const [dirty, setDirty] = useState(false);
  useBlocker({
    disabled: !dirty,
    shouldBlockFn: () => !window.confirm("Thay đổi chưa được lưu. Bạn có muốn rời trang và bỏ các thay đổi?"),
  });
  return { dirty, setDirty };
}

interface FormProps<T extends z.ZodType> {
  schema: T;
  submitLabel: string;
  onSubmit: (values: z.infer<T>) => Promise<unknown>;
  children: ReactNode;
  onCancel?: () => void;
  editor?: ReturnType<typeof useEditor>;
  onPendingChange?: (pending: boolean) => void;
}

export function Form<T extends z.ZodType>({
  schema,
  submitLabel,
  onSubmit,
  children,
  editor,
  onCancel,
  onPendingChange,
}: FormProps<T>) {
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<string>();
  const [pending, setPending] = useState(false);

  async function submit(form: HTMLFormElement) {
    if (pending) return;
    setFailure(undefined);
    const parsed = schema.safeParse(Object.fromEntries(new FormData(form)));
    if (!parsed.success) {
      const issues: Record<string, string> = {};
      for (const issue of parsed.error.issues) {
        issues[issue.path.join(".")] ??= issue.code === "too_small" ? "Hãy điền thông tin này." : issue.message;
      }
      setErrors(issues);
      const first = form.elements.namedItem(Object.keys(issues)[0] ?? "");
      if (first instanceof HTMLElement) first.focus();
      return;
    }

    setErrors({});
    setPending(true);
    onPendingChange?.(true);
    try {
      await onSubmit(parsed.data);
      editor?.setDirty(false);
    } catch (error) {
      setFailure(error instanceof Error ? error.message : "Không lưu được");
    } finally {
      setPending(false);
      onPendingChange?.(false);
    }
  }

  return (
    <form
      noValidate
      aria-busy={pending}
      className="space-y-5"
      onChange={(event) => {
        editor?.setDirty(true);
        const field = event.target;
        if ("name" in field && typeof field.name === "string" && errors[field.name]) {
          const updated = { ...errors };
          delete updated[field.name];
          setErrors(updated);
        }
      }}
      onSubmit={(event) => {
        event.preventDefault();
        void submit(event.currentTarget);
      }}
    >
      <fieldset className="min-w-0 space-y-5 disabled:opacity-70" disabled={pending}>
        <FieldErrors value={errors}>{children}</FieldErrors>
      </fieldset>
      {failure && (
        <p role="alert" className="rounded-lg bg-destructive/10 p-3 text-destructive">
          {failure}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-end gap-2 border-t pt-4">
        {editor?.dirty && (
          <p role="status" className="mr-auto text-[13px] text-muted-foreground">
            Có thay đổi chưa lưu
          </p>
        )}
        {onCancel && (
          <Button type="button" variant="outline" disabled={pending} onClick={onCancel}>
            Hủy
          </Button>
        )}
        <Button type="submit" disabled={pending}>
          {pending && <LoaderCircle className="motion-safe:animate-spin" />}
          {pending ? "Đang lưu…" : submitLabel}
        </Button>
      </div>
    </form>
  );
}

export function CreateDialog<T extends z.ZodType>({
  title,
  trigger,
  onSubmit,
  ...form
}: FormProps<T> & { title: string; trigger?: ReactElement }) {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!pending) setOpen(next);
      }}
    >
      <Dialog.Trigger asChild>
        {trigger ?? (
          <Button>
            <Plus />
            {title}
          </Button>
        )}
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="overlay" />
        <Dialog.Content
          className="modal"
          aria-describedby={undefined}
          onPointerDownOutside={(event) => event.preventDefault()}
        >
          <div className="mb-5 flex items-center justify-between gap-3">
            <Dialog.Title className="text-xl font-semibold tracking-tight">{title}</Dialog.Title>
            <Dialog.Close className="icon-button -mr-2" disabled={pending} aria-label="Đóng">
              <X className="size-5" />
            </Dialog.Close>
          </div>
          <Form
            {...form}
            onCancel={() => setOpen(false)}
            onPendingChange={setPending}
            onSubmit={async (values) => {
              await onSubmit(values);
              setOpen(false);
            }}
          />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

interface FieldProps {
  name: string;
  label: string;
  hint?: string;
}

function useField({ name, hint }: FieldProps) {
  const id = useId();
  const error = use(FieldErrors)[name];
  const note = error ?? hint;
  return {
    control: { id, name, "aria-invalid": Boolean(error), "aria-describedby": note ? `${id}-note` : undefined },
    note: note && (
      <p
        id={`${id}-note`}
        role={error ? "alert" : undefined}
        className={error ? "text-[13px] text-destructive" : "text-[13px] text-muted-foreground"}
      >
        {note}
      </p>
    ),
  };
}

export function TextField({ label, hint, ...props }: FieldProps & ComponentProps<"input">) {
  const { control, note } = useField({ name: props.name, label, hint });
  return (
    <div className="min-w-0 space-y-2">
      <Label htmlFor={control.id}>{label}</Label>
      <Input {...props} {...control} />
      {note}
    </div>
  );
}

export function TextAreaField({ label, hint, ...props }: FieldProps & ComponentProps<"textarea">) {
  const { control, note } = useField({ name: props.name, label, hint });
  return (
    <div className="min-w-0 space-y-2">
      <Label htmlFor={control.id}>{label}</Label>
      <Textarea {...props} {...control} />
      {note}
    </div>
  );
}

export function SelectField({
  label,
  hint,
  name,
  options,
  defaultValue,
}: FieldProps & { options: Record<string, string>; defaultValue?: string }) {
  const { control, note } = useField({ name, label, hint });
  return (
    <div className="min-w-0 space-y-2">
      <Label htmlFor={control.id}>{label}</Label>
      <NativeSelect className="w-full" {...control} defaultValue={defaultValue}>
        {Object.entries(options).map(([value, text]) => (
          <NativeSelectOption key={value} value={value}>
            {text}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      {note}
    </div>
  );
}
