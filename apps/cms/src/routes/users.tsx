import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Collection } from "@/components/collection";
import { PageHeader } from "@/components/page";
import { formatDate } from "@/lib/format";
import { usersQuery } from "@/lib/queries";

export const Route = createFileRoute("/users")({
  loader: ({ context }) => context.queryClient.ensureQueryData(usersQuery),
  component: UsersPage,
});

function UsersPage() {
  const { data: users } = useSuspenseQuery(usersQuery);
  return (
    <div className="space-y-6">
      <PageHeader title="Người dùng" description="Tài khoản dùng chung cho tất cả ứng dụng." />
      <Collection
        name="Người dùng"
        items={users}
        limit={200}
        placeholder="Tìm theo tên hoặc email"
        search={(user) => `${user.name} ${user.email}`}
        empty="Chưa có ai đăng nhập từ ứng dụng."
        columns={[
          {
            label: "Email",
            render: (user) => (
              <div className="flex items-center gap-3">
                <span
                  className="grid size-9 shrink-0 place-items-center rounded-full bg-accent text-accent-foreground"
                  aria-hidden="true"
                >
                  {user.email.charAt(0).toUpperCase()}
                </span>
                <span>{user.email}</span>
              </div>
            ),
          },
          { label: "Họ tên", render: (user) => user.name || "Chưa cập nhật" },
          { label: "Ngày đăng ký", render: (user) => formatDate(user.createdAt) },
        ]}
      />
    </div>
  );
}
