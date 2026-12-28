import { z } from "zod";
import { Id, Timestamp } from "./common.ts";

/** Nhân sự vào CMS. Danh tính do Cloudflare Access cấp, không nằm trong bảng user. */
export const AdminIdentity = z.object({ email: z.email() }).meta({ id: "AdminIdentity" });
export type AdminIdentity = z.infer<typeof AdminIdentity>;

/** Người dùng app. Một tài khoản dùng chung cho mọi app. */
export const User = z
  .object({ id: z.string(), email: z.email(), name: z.string(), createdAt: Timestamp })
  .meta({ id: "User" });
export type User = z.infer<typeof User>;

/** ID token do Firebase cấp cho trang web, dùng để đổi lấy phiên đăng nhập của API. */
export const FirebaseSignIn = z.object({ idToken: z.string().min(1).max(8192) }).meta({ id: "FirebaseSignIn" });
export type FirebaseSignIn = z.infer<typeof FirebaseSignIn>;

export const Plan = z.enum(["trial", "pro"]);
export type Plan = z.infer<typeof Plan>;

export const LicenseStatus = z.enum(["active", "revoked"]);
export type LicenseStatus = z.infer<typeof LicenseStatus>;

/** Quyền dùng của một người với một app. */
export const License = z
  .object({
    id: Id,
    plan: Plan,
    status: LicenseStatus,
    expiresAt: Timestamp.nullable(),
    createdAt: Timestamp,
    updatedAt: Timestamp,
    user: User,
  })
  .meta({ id: "License" });
export type License = z.infer<typeof License>;

export const CreateLicense = z
  .object({ email: z.string().trim().toLowerCase().pipe(z.email()), plan: Plan, expiresAt: Timestamp.nullable() })
  .meta({ id: "CreateLicense" });
export type CreateLicense = z.infer<typeof CreateLicense>;

export const UpdateLicense = z
  .object({ plan: Plan, status: LicenseStatus, expiresAt: Timestamp.nullable(), expectedUpdatedAt: Timestamp })
  .partial()
  .meta({ id: "UpdateLicense" });
export type UpdateLicense = z.infer<typeof UpdateLicense>;

/** Câu trả lời cho app desktop: `active` đã tính cả thu hồi lẫn hết hạn. */
export const Entitlement = z
  .object({ active: z.boolean(), plan: Plan.nullable(), expiresAt: Timestamp.nullable() })
  .meta({ id: "Entitlement" });
export type Entitlement = z.infer<typeof Entitlement>;
