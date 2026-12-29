import { ConnectionCheck, type Connection } from "@app-hub/contracts";
import { useQuery } from "@tanstack/react-query";
import { useContext } from "react";
import { request } from "@/lib/api";
import { base, Studio } from "./shared";

/** Không dùng lẫn danh sách khi đổi kết nối hoặc khi một khóa vừa được thay. */
export function useModelList(account: Connection | undefined, auto: boolean) {
  const { app, roles } = useContext(Studio);
  const allowed =
    roles.includes("secrets") && !!account?.enabled && (account.provider === "vilao" || account.provider === "custom");
  const query = useQuery({
    queryKey: ["studio", app, "list-models", account?.id, account?.revision],
    queryFn: () => {
      if (!allowed || !account) throw new Error("Không có quyền đọc danh sách.");
      return request(ConnectionCheck, "POST", base(app) + "connections/" + account.id + "/models");
    },
    enabled: allowed && auto,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    gcTime: 0,
  });
  const busy = query.isFetching;
  const result = allowed && !busy && !query.isError ? query.data : undefined;
  const note = !allowed
    ? ""
    : busy
      ? "Đang lấy danh sách model…"
      : query.isError
        ? "Không đọc được danh sách. Kiểm tra quyền và kết nối hoặc nhập tên trực tiếp."
        : result?.status === "denied"
          ? "Nhà cung cấp từ chối khóa. Kiểm tra quyền truy cập."
          : result?.status === "unlisted"
            ? "Nhà cung cấp chưa hỗ trợ danh sách tại URL này. Có thể nhập tên trực tiếp."
            : result?.status === "failed"
              ? "Không nhận được danh sách hợp lệ. Có thể nhập tên trực tiếp."
              : result && !result.models.length
                ? "Danh sách trống. Có thể nhập tên trực tiếp."
                : "";
  return {
    allowed,
    busy,
    note,
    list: result?.status === "ok" ? result.models : undefined,
    reload: () => {
      if (allowed) void query.refetch();
    },
  };
}
