import type { GrantTarget, ManualGrant } from "@app-hub/contracts";
import { BadgeCheck, Clock3 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatDate, formatNumber } from "@/lib/format";
import { PLAN_LABELS } from "@/lib/labels";
import { licenseState } from "@/lib/workspace";
import { money } from "./values";

export function Recipient({ target, reset }: { target: GrantTarget; reset: () => void }) {
  const { user, access, entitlement, license, pendingLicense } = target;
  const plan = entitlement.active && entitlement.plan ? PLAN_LABELS[entitlement.plan] : "Free";
  const state = license && licenseState(license);
  return (
    <div className="space-y-1 wrap-anywhere rounded-xl bg-muted/60 p-4 text-sm">
      <div className="flex items-center gap-2 font-medium">
        {user ? (
          <BadgeCheck className="size-4 shrink-0 text-accent-foreground" />
        ) : (
          <Clock3 className="size-4 shrink-0" />
        )}
        <span className="min-w-0 grow">{target.email}</span>
        <Button type="button" size="sm" variant="outline" onClick={reset}>
          Đổi email
        </Button>
      </div>
      {user ? (
        <>
          <p>
            {user.name && user.name + " / "}
            {plan}
            {access && " / " + formatNumber(access.availableCredits) + " credit khả dụng"}
          </p>
          {license && (
            <p className="text-muted-foreground">
              License {PLAN_LABELS[license.plan]}{" "}
              {state === "revoked"
                ? "đã thu hồi"
                : state === "expired"
                  ? "đã hết hạn"
                  : license.expiresAt
                    ? "đến " + formatDate(license.expiresAt)
                    : "không thời hạn"}
              .
            </p>
          )}
          {entitlement.active &&
            entitlement.plan === "pro" &&
            (state !== "active" || license?.plan !== "pro" || entitlement.expiresAt !== license.expiresAt) && (
              <p>Gói Pro còn hiệu lực từ nguồn khác. Thao tác này không đổi thuê bao đã mua.</p>
            )}
        </>
      ) : (
        <p>Chưa có tài khoản đã xác minh. Đơn sẽ chờ người dùng xác minh đúng email và mở app hoặc hồ sơ.</p>
      )}
      {pendingLicense && <p>Đã có license chờ nhận. Có thể cấp thêm credit riêng.</p>}
    </div>
  );
}

export function GrantSummary({ value }: { value: ManualGrant }) {
  const { license, payment, credits, note } = value;
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm wrap-anywhere [&_dt]:text-muted-foreground [&_dd]:text-right [&_dd]:font-medium">
      <dt>Người nhận</dt>
      <dd>{value.email}</dd>
      <dt>License</dt>
      <dd>
        {license
          ? PLAN_LABELS[license.plan] +
            (license.expiresAt ? " đến " + formatDate(license.expiresAt) : " không thời hạn")
          : "Giữ nguyên"}
      </dd>
      <dt>Credit cấp thêm</dt>
      <dd>{formatNumber(credits)}</dd>
      {payment && (
        <>
          <dt>Kênh bán</dt>
          <dd>{payment.channel}</dd>
          <dt>Mã đơn</dt>
          <dd>{payment.reference}</dd>
          <dt>Đã thu</dt>
          <dd>{money(payment)}</dd>
          <dt>Phí khi lập đơn</dt>
          <dd>{payment.feeMinor === undefined ? "Chưa ghi" : money({ ...payment, amountMinor: payment.feeMinor })}</dd>
          {payment.currency === "VND" && (
            <>
              <dt>Tỷ giá khi lập đơn</dt>
              <dd>{payment.vndPerUsd ? formatNumber(payment.vndPerUsd) + " VND/USD" : "Chưa ghi"}</dd>
            </>
          )}
        </>
      )}
      {note && (
        <>
          <dt>Ghi chú nội bộ</dt>
          <dd>{note}</dd>
        </>
      )}
    </dl>
  );
}
