import { License } from "@app-hub/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ConfirmAction } from "@/components/actions";
import { request } from "@/lib/api";
import { licensesQuery } from "@/lib/queries";
import { licenseState } from "@/lib/workspace";

interface Props {
  app: string;
  license: License;
  onRevoked?: () => void;
}

export function RevokeLicense({ app, license, onRevoked }: Props) {
  const client = useQueryClient();
  const revoke = useMutation({
    mutationFn: () =>
      request(License, "PATCH", `/apps/${app}/licenses/${license.id}`, {
        status: "revoked",
        expectedUpdatedAt: license.updatedAt,
      }),
    onSuccess: () => {
      toast.success("Đã thu hồi license");
      onRevoked?.();
    },
    onError: (error) => toast.error(error.message),
    onSettled: () =>
      Promise.all([
        client.invalidateQueries({ queryKey: licensesQuery(app).queryKey }),
        client.invalidateQueries({ queryKey: ["studio", app] }),
      ]),
  });
  if (licenseState(license) !== "active") return null;
  return (
    <ConfirmAction
      title="Thu hồi license?"
      description={`Chỉ thu hồi license cấp tay của ${license.user.email}. Kỳ Pro qua Polar và credit cấp tay vẫn được giữ.`}
      label="Thu hồi"
      disabled={revoke.isPending}
      onConfirm={() => revoke.mutate()}
    />
  );
}
