import { AdminIdentity, App, License, Post, Release, Template, User } from "@app-hub/contracts";
import { queryOptions } from "@tanstack/react-query";
import { z } from "zod";
import { request } from "./api";

/** Khóa bắt đầu bằng ["apps", slug, loại], nên làm mới theo tiền tố là đủ cho cả danh sách lẫn chi tiết. */
export const meQuery = queryOptions({
  queryKey: ["me"],
  queryFn: () => request(AdminIdentity, "GET", "/me"),
});

export const appsQuery = queryOptions({
  queryKey: ["apps"],
  queryFn: () => request(z.array(App), "GET", "/apps"),
});

export const usersQuery = queryOptions({
  queryKey: ["users"],
  queryFn: () => request(z.array(User), "GET", "/users"),
});

function resource<T extends z.ZodType>(name: string, schema: T) {
  return {
    list: (app: string) =>
      queryOptions({
        queryKey: ["apps", app, name],
        queryFn: () => request(z.array(schema), "GET", `/apps/${app}/${name}`),
      }),
    detail: (app: string, id: string) =>
      queryOptions({
        queryKey: ["apps", app, name, id],
        queryFn: () => request(schema, "GET", `/apps/${app}/${name}/${id}`),
      }),
  };
}

export const appQuery = (app: string) =>
  queryOptions({
    queryKey: ["apps", app, "info"],
    queryFn: () => request(App, "GET", `/apps/${app}`),
  });

export const releaseQueries = resource("releases", Release);
export const templateQueries = resource("templates", Template);
export const postQueries = resource("posts", Post);
export const licensesQuery = (app: string) =>
  queryOptions({
    queryKey: ["apps", app, "licenses"],
    queryFn: () => request(z.array(License), "GET", `/apps/${app}/licenses`),
  });
