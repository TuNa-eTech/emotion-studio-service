import { AiAccess, AiCatalog, AiJob, AiQuote, AiRequest, ApiError, CreateAiJob, QuoteInput } from "@app-hub/contracts";
import { expect, it } from "vitest";
import samples from "./fixtures/studio.json";

it("đọc mẫu chung cho desktop và bảo toàn lỗi có dữ liệu", () => {
  expect(AiAccess.parse(samples.access)).toEqual(samples.access);
  expect(AiCatalog.parse(samples.catalog)).toEqual(samples.catalog);
  expect(AiQuote.parse(samples.quote)).toEqual(samples.quote);
  expect(AiJob.parse(samples.job)).toEqual(samples.job);
  expect(samples.errors.map((entry) => ApiError.parse(entry))).toEqual(samples.errors);
  for (const request of samples.requests) {
    const body = { requestKey: crypto.randomUUID(), quoteId: samples.quote.quoteId, request };
    expect(CreateAiJob.parse(body)).toEqual(body);
    expect(CreateAiJob.safeParse({ ...body, quoteId: undefined }).success).toBe(false);
    expect(QuoteInput.safeParse({ request, plannedAssets: [] }).success).toBe(false);
  }
});

it("không nhận giá, model, đường dẫn hay danh tính từ app", () => {
  const request = samples.requests[0]!;
  for (const field of ["model", "price", "user", "provider", "url", "path", "accountId", "credits"]) {
    expect(AiRequest.safeParse({ ...request, [field]: "x" }).success).toBe(false);
    expect(AiRequest.safeParse({ ...request, input: { ...request.input, [field]: "x" } }).success).toBe(false);
  }
  expect(
    AiRequest.safeParse({
      ...request,
      input: { prompt: "Mưa", assets: [{ role: "first", assetId: crypto.randomUUID(), url: "https://example.org" }] },
    }).success,
  ).toBe(false);
});
