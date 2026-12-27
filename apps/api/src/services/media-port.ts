import type { AiJobOutput, AiRequest, AiAssetRole, ModelMapping, StudioProvider } from "@app-hub/contracts";
import type { BatchItem } from "drizzle-orm/batch";
import type { Db } from "../db/client.ts";
import { AppError } from "../lib/errors.ts";

interface Owner {
  appId: string;
  userId: string;
}
interface MediaInput extends Owner {
  request: AiRequest;
}
interface OutputInput extends Owner {
  jobId: string;
}
export interface MediaPort {
  supportsMedia(input: { provider: StudioProvider; model: string; mapping?: ModelMapping; request: AiRequest }): boolean;
  validateMediaAssets(
    db: Db,
    input: MediaInput & { provider?: StudioProvider },
  ): Promise<
    {
      role: AiAssetRole;
      assetId: string;
      sizeBytes: number;
      mimeType: string;
      width: number;
      height: number;
      durationMs: number | null;
      hasAudio: boolean;
      expiresAt: string;
    }[]
  >;
  reserveMediaStatements(
    db: Db,
    input: MediaInput & {
      jobId: string;
      providerAccountId: string;
      provider: StudioProvider;
      model: string;
      mapping?: ModelMapping;
      estimatedMicros: number | null;
      unit: string;
      units: number;
      credentialVersion?: string;
    },
  ): readonly BatchItem<"sqlite">[];
  listMediaOutputs(db: Db, input: OutputInput & { resultUrl: string }): Promise<AiJobOutput[]>;
  serveMediaResult(env: Env, db: Db, input: OutputInput & { index: number }): Promise<Response>;
}

export const paused = () => new AppError("service_paused", "Dịch vụ AI đang tạm dừng");
const unavailable = (): never => {
  throw paused();
};

/** Không công bố hoặc giữ credit khi thiếu bộ xử lý, kể cả ở môi trường thử. */
export const media: MediaPort = {
  supportsMedia: () => false,
  validateMediaAssets: unavailable,
  reserveMediaStatements: unavailable,
  listMediaOutputs: unavailable,
  serveMediaResult: unavailable,
};
