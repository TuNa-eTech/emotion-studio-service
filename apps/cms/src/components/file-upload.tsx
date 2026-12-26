import type { StoredFile } from "@app-hub/contracts";
import { LoaderCircle, Upload } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { uploadFile } from "@/lib/upload";

interface FileUploadProps {
  app: string;
  label: string;
  accept?: string;
  context?: string;
  onUploaded: (file: StoredFile) => Promise<unknown>;
}

export function FileUpload({ app, label, accept, context, onUploaded }: FileUploadProps) {
  const input = useRef<HTMLInputElement>(null);
  const [progress, setProgress] = useState<number>();

  async function upload(file: File) {
    setProgress(0);
    try {
      await onUploaded(await uploadFile(app, file, setProgress));
      toast.success(`Đã tải lên ${file.name}`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Không tải lên được");
    } finally {
      setProgress(undefined);
    }
  }

  return (
    <>
      <input
        ref={input}
        type="file"
        accept={accept}
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0];
          // Xóa lựa chọn để chọn lại đúng file đó vẫn kích hoạt sự kiện.
          event.target.value = "";
          if (file) void upload(file);
        }}
      />
      <Button
        type="button"
        variant="outline"
        aria-label={context ? `${label} cho ${context}` : undefined}
        disabled={progress !== undefined}
        onClick={() => input.current?.click()}
      >
        {progress === undefined ? <Upload /> : <LoaderCircle className="motion-safe:animate-spin" />}
        {progress === undefined ? label : `Đang tải ${Math.round(progress * 100)}%`}
      </Button>
    </>
  );
}
