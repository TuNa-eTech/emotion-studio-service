import { type ComponentProps, createContext, type ReactNode, use, useId, useState } from "react";
import type { z } from "zod";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";

const FieldErrors = createContext<Record<string, string>>({});

interface FormProps<T extends z.ZodType> {
  /** Cùng schema mà API dùng, nên lỗi hiện ra trước khi gửi. */
  schema: T;
  submitLabel: string;
  onSubmit: (values: z.infer<T>) => Promise<unknown>;
  /** Xóa trắng các ô sau khi lưu; dùng cho form thêm mới. */
  resetOnSuccess?: boolean;
  children: ReactNode;
}

export function Form<T extends z.ZodType>({ schema, submitLabel, onSubmit, resetOnSuccess, children }: FormProps<T>) {
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<string>();
  const [pending, setPending] = useState(false);

  async function submit(form: HTMLFormElement) {
    setFailure(undefined);
    const parsed = schema.safeParse(Object.fromEntries(new FormData(form)));
    if (!parsed.success) {
      setErrors(Object.fromEntries(parsed.error.issues.map((issue) => [issue.path.join("."), issue.message])));
      return;
    }
    setErrors({});
    setPending(true);
    try {
      await onSubmit(parsed.data);
      if (resetOnSuccess) form.reset();
    } catch (error) {
      setFailure(error instanceof Error ? error.message : "Không lưu được");
    } finally {
      setPending(false);
    }
  }

  return (
    <form
      noValidate
      className="max-w-2xl space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit(event.currentTarget);
      }}
    >
      <FieldErrors value={errors}>{children}</FieldErrors>
      {failure && (
        <p role="alert" className="text-sm text-destructive">
          {failure}
        </p>
      )}
      <Button type="submit" disabled={pending}>
        {pending ? "Đang lưu…" : submitLabel}
      </Button>
    </form>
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
      <p id={`${id}-note`} className={error ? "text-sm text-destructive" : "text-sm text-muted-foreground"}>
        {note}
      </p>
    ),
  };
}

export function TextField({ label, hint, ...props }: FieldProps & ComponentProps<"input">) {
  const { control, note } = useField({ name: props.name, label, hint });
  return (
    <div className="space-y-1.5">
      <Label htmlFor={control.id}>{label}</Label>
      <Input {...props} {...control} />
      {note}
    </div>
  );
}

export function TextAreaField({ label, hint, ...props }: FieldProps & ComponentProps<"textarea">) {
  const { control, note } = useField({ name: props.name, label, hint });
  return (
    <div className="space-y-1.5">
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
    <div className="space-y-1.5">
      <Label htmlFor={control.id}>{label}</Label>
      <NativeSelect {...control} defaultValue={defaultValue}>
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
