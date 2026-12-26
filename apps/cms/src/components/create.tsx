import {
  App,
  CreateApp,
  CreateLicense,
  CreatePost,
  CreateRelease,
  CreateTemplate,
  License,
  Post,
  Release,
  Template,
} from "@app-hub/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type { ReactElement } from "react";
import { toast } from "sonner";
import { z } from "zod";
import { CreateDialog, SelectField, TextAreaField, TextField } from "@/components/form";
import { request } from "@/lib/api";
import { CHANNEL_LABELS, PLAN_LABELS, POST_KIND_LABELS } from "@/lib/labels";
import { appsQuery, licensesQuery, postQueries, releaseQueries, templateQueries } from "@/lib/queries";

export function AddApp() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  return (
    <CreateDialog
      title="Thêm ứng dụng"
      schema={CreateApp}
      submitLabel="Tạo ứng dụng"
      onSubmit={async (values) => {
        const app = await request(App, "POST", "/apps", values);
        await queryClient.invalidateQueries({ queryKey: appsQuery.queryKey, exact: true });
        await navigate({ to: "/apps/$app/releases", params: { app: app.slug } });
      }}
    >
      <TextField name="name" label="Tên ứng dụng" autoComplete="off" placeholder="Emotion Studio" />
      <TextField
        name="slug"
        label="Slug"
        placeholder="emotion-studio"
        hint="Nằm trong đường dẫn API, không đổi được sau khi tạo."
      />
      <TextField name="tagline" label="Mô tả ngắn" />
    </CreateDialog>
  );
}

interface CreateProps {
  app: string;
  trigger?: ReactElement;
}

export function AddRelease({ app, trigger }: CreateProps) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  return (
    <CreateDialog
      trigger={trigger}
      title="Tạo phiên bản"
      schema={CreateRelease}
      submitLabel="Tạo bản nháp"
      onSubmit={async (values) => {
        const release = await request(Release, "POST", `/apps/${app}/releases`, values);
        await queryClient.invalidateQueries({ queryKey: releaseQueries.list(app).queryKey });
        await navigate({ to: "/apps/$app/releases/$id", params: { app, id: release.id } });
      }}
    >
      <div className="grid gap-5 sm:grid-cols-2">
        <TextField name="version" label="Phiên bản" placeholder="1.2.0" autoComplete="off" />
        <SelectField name="channel" label="Kênh" options={CHANNEL_LABELS} />
      </div>
      <TextAreaField name="changelog" label="Thay đổi" rows={6} hint="Viết bằng Markdown." />
    </CreateDialog>
  );
}

export function AddPost({ app, trigger }: CreateProps) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  return (
    <CreateDialog
      trigger={trigger}
      title="Viết bài mới"
      schema={CreatePost}
      submitLabel="Tạo bản nháp"
      onSubmit={async (values) => {
        const post = await request(Post, "POST", `/apps/${app}/posts`, values);
        await queryClient.invalidateQueries({ queryKey: postQueries.list(app).queryKey });
        await navigate({ to: "/apps/$app/posts/$id", params: { app, id: post.id } });
      }}
    >
      <SelectField name="kind" label="Loại bài viết" options={POST_KIND_LABELS} />
      <TextField name="title" label="Tiêu đề" autoComplete="off" />
      <TextField name="slug" label="Slug" placeholder="ra-mat-ban-1-0" hint="Phần cuối của đường dẫn bài viết." />
      <TextField name="excerpt" label="Tóm tắt" />
      <TextAreaField name="body" label="Nội dung" rows={6} hint="Viết bằng Markdown." />
    </CreateDialog>
  );
}

export function AddTemplate({ app, trigger }: CreateProps) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  return (
    <CreateDialog
      trigger={trigger}
      title="Tạo mẫu"
      schema={CreateTemplate}
      submitLabel="Tạo bản nháp"
      onSubmit={async (values) => {
        const template = await request(Template, "POST", `/apps/${app}/templates`, values);
        await queryClient.invalidateQueries({ queryKey: templateQueries.list(app).queryKey });
        await navigate({ to: "/apps/$app/templates/$id", params: { app, id: template.id } });
      }}
    >
      <TextField name="name" label="Tên mẫu" autoComplete="off" />
      <TextField name="slug" label="Slug" hint="Ứng dụng dùng slug để nhận diện mẫu. Không đổi được sau khi tạo." />
      <TextField name="category" label="Nhóm" placeholder="Tiêu đề, phụ đề, chuyển cảnh…" />
      <TextAreaField name="description" label="Mô tả" rows={3} />
    </CreateDialog>
  );
}

/** License có hiệu lực hết ngày được chọn theo giờ của người cấp. */
const LicenseForm = CreateLicense.extend({
  expiresAt: z
    .union([z.literal(""), z.iso.date()])
    .transform((day) => (day ? new Date(`${day}T23:59:59`).toISOString() : null)),
});

export function AddLicense({ app, trigger }: CreateProps) {
  const queryClient = useQueryClient();
  return (
    <CreateDialog
      trigger={trigger}
      title="Cấp license"
      schema={LicenseForm}
      submitLabel="Cấp license"
      onSubmit={async (values) => {
        await request(License, "POST", `/apps/${app}/licenses`, values);
        await queryClient.invalidateQueries({ queryKey: licensesQuery(app).queryKey });
        toast.success("Đã cấp license");
      }}
    >
      <TextField name="email" label="Email" type="email" hint="Người này phải từng đăng nhập từ ứng dụng." />
      <SelectField name="plan" label="Gói" options={PLAN_LABELS} />
      <TextField name="expiresAt" label="Hết hạn" type="date" hint="Bỏ trống nếu không thời hạn." />
    </CreateDialog>
  );
}
