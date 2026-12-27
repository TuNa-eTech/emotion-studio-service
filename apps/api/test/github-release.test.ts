import type { Release } from "@app-hub/contracts";
import { env } from "cloudflare:workers";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { admin, publicFetch } from "./helpers.ts";

const repo = "TuNa-eTech/emotion-studio";
const issuer = "https://token.actions.githubusercontent.com";
const audience = "https://api.emotionstudio.dev/releases";
const app = "emotion-studio";
const path = "/v1/apps/emotion-studio";
const route = path + "/github-release";
const { privateKey, publicKey } = await generateKeyPair("RS256");
const jwk = { ...(await exportJWK(publicKey)), kid: "test" };
const contents = "abc";
const digest = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
const intel = (version: string) => ({
  platform: "macos-x64",
  filename: `Emotion-Studio-${version}-macos-x64.dmg`,
  size: contents.length,
  sha256: digest,
});
function manifest(version: string, windows: "zip" | "exe" = "zip", linux: "tar.gz" | "deb" = "tar.gz") {
  return {
    tag: "v" + version,
    changelog: "Phiên bản thử",
    assets: ["macos-arm64", "windows-x64", "linux-x64"].map((platform, index) => ({
      platform,
      filename: `Emotion-Studio-${version}-${platform}.${["dmg", windows, linux][index]}`,
      size: contents.length,
      sha256: digest,
    })),
  };
}

async function token(tag: string, claims: Record<string, unknown> = {}) {
  const ref = "refs/tags/" + tag;
  return new SignJWT({
    repository: repo,
    repository_id: "1499345839",
    repository_owner_id: "70469740",
    event_name: "push",
    ref_type: "tag",
    ref,
    workflow_ref: repo + "/.github/workflows/release.yml@" + ref,
    iss: issuer,
    aud: audience,
    exp: Math.floor(Date.now() / 1000) + 300,
    ...claims,
  })
    .setIssuedAt()
    .setProtectedHeader({ alg: "RS256", kid: "test" })
    .sign(privateKey);
}

async function publish(body: ReturnType<typeof manifest>, authorization?: string) {
  return publicFetch(route, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: authorization ?? "Bearer " + (await token(body.tag)),
    },
    body: JSON.stringify(body),
  });
}

const calls: string[] = [];
let badRedirect = false;
let broken = false;
let duringDownload: (() => Promise<void>) | undefined;

beforeAll(async () => {
  await admin("POST", "/apps", { slug: app, name: "Emotion Studio", tagline: "" }, 201);
});
beforeEach(() => {
  calls.length = 0;
  badRedirect = false;
  broken = false;
  duringDownload = undefined;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === issuer + "/.well-known/jwks") return Response.json({ keys: [jwk] });
    expect(new Headers(init?.headers).has("authorization")).toBe(false);
    expect(init?.redirect).toBe("manual");
    calls.push(url);
    if (url.startsWith("https://github.com/" + repo + "/releases/download/")) {
      return Response.redirect(
        (badRedirect ? "https://example.com" : "https://release-assets.githubusercontent.com") + new URL(url).pathname,
      );
    }
    if (!url.startsWith("https://release-assets.githubusercontent.com/")) throw new Error("Unexpected fetch");
    const run = duringDownload;
    duringDownload = undefined;
    await run?.();
    return new Response(broken && url.endsWith(".zip") ? "xyz" : contents, { headers: { "Content-Length": "3" } });
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("nhận bản phát hành qua GitHub Actions", () => {
  it("xác minh chữ ký, thời hạn, repo, chủ sở hữu, workflow và tag trước khi tải", async () => {
    const body = manifest("1.0.0");
    expect((await publish(body, "Bearer invalid")).status).toBe(401);
    expect((await publish(body, "")).status).toBe(401);
    for (const claims of [
      { iss: "other" },
      { aud: "other" },
      { exp: 1 },
      { repository: "fork/emotion-studio" },
      { repository_id: "1" },
      { repository_owner_id: "2" },
      { event_name: "pull_request" },
      { ref: "refs/tags/v1.0.1" },
      { ref_type: "branch" },
      { workflow_ref: "other" },
      { job_workflow_ref: "other" },
    ]) {
      expect([401, 403]).toContain((await publish(body, "Bearer " + (await token(body.tag, claims)))).status);
    }
    expect(calls).toHaveLength(0);
  });

  it("từ chối tag beta, nền tảng trùng, sai tên file hoặc sai phiên bản", async () => {
    const body = manifest("1.0.0");
    for (const other of [
      manifest("1.0.0-beta.1"),
      manifest("01.0.0"),
      { ...body, assets: [] },
      { ...body, assets: [body.assets[0]!, body.assets[0]!] },
      { ...body, assets: manifest("1.1.0").assets },
      { ...body, assets: [{ ...body.assets[0]!, filename: "../x.zip" }] },
      { ...body, assets: [{ ...intel("1.0.0"), filename: body.assets[0]!.filename }] },
      { ...body, assets: [{ ...intel("1.0.0"), filename: "Emotion-Studio-1.0.0-macos-x64.exe" }] },
    ])
      expect((await publish(other)).status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it("giới hạn chuyển hướng, xác minh dung lượng và SHA-256 trên R2 trước khi công bố cả bộ", async () => {
    const body = manifest("2.0.0");
    badRedirect = true;
    expect((await publish(body)).status).toBe(422);
    expect(calls.every((url) => url.startsWith("https://github.com/"))).toBe(true);
    badRedirect = false;
    expect((await publish({ ...body, assets: [{ ...body.assets[0]!, size: 4 }] })).status).toBe(422);
    broken = true;
    expect((await publish(body)).status).toBe(503);
    const list = await publicFetch(path + "/releases");
    expect((await list.json<Release[]>()).some((item) => item.version === "2.0.0")).toBe(false);
    expect((await env.FILES.list({ prefix: "emotion-studio/github/v2.0.0/" })).objects).toHaveLength(0);
  });

  it("công bố bốn file cùng lúc, tải lại đúng nội dung và không nhân đôi khi chạy lại", async () => {
    const body = manifest("3.0.0");
    body.assets.push(intel("3.0.0"));
    const response = await publish(body);
    const data = await response.json<Release>();
    expect(response.status, JSON.stringify(data)).toBe(200);
    expect(data).toMatchObject({ version: "3.0.0", status: "published", channel: "stable" });
    expect(data.assets).toHaveLength(4);
    for (const { platform, file } of data.assets) {
      const redirect = await publicFetch(path + "/download/" + platform);
      expect(redirect.headers.get("Location")).toBe(file.url);
      expect(await (await publicFetch(file.url)).bytes()).toEqual(new TextEncoder().encode(contents));
      expect(file.sha256).toBe(digest);
    }
    calls.length = 0;
    expect(await (await publish(body)).json()).toEqual(data);
    expect(calls).toHaveLength(0);
  });

  it("nút tải Windows và Linux chuyển sang EXE và DEB, giữ nguyên liên kết ZIP và TAR.GZ", async () => {
    const windows = path + "/download/windows-x64";
    const linux = path + "/download/linux-x64";
    expect((await publish(manifest("0.1.0"))).status).toBe(200);
    const zip = (await publicFetch(windows)).headers.get("Location")!;
    const tar = (await publicFetch(linux)).headers.get("Location")!;
    expect(zip).toContain("Emotion-Studio-0.1.0-windows-x64.zip");
    expect(tar).toContain("Emotion-Studio-0.1.0-linux-x64.tar.gz");
    expect((await publish(manifest("0.1.0", "exe"))).status).toBe(409);
    expect((await publish(manifest("0.1.0", "zip", "deb"))).status).toBe(409);

    const body = manifest("0.1.1", "exe", "deb");
    body.assets.push(intel("0.1.1"));
    const release = await (await publish(body)).json<Release>();
    expect(release.assets).toHaveLength(4);
    for (const [target, extension, type] of [
      ["windows-x64", "exe", "application/vnd.microsoft.portable-executable"],
      ["linux-x64", "deb", "application/vnd.debian.binary-package"],
    ] as const) {
      const { file } = release.assets.find(({ platform }) => platform === target)!;
      expect(file.filename).toBe(`Emotion-Studio-0.1.1-${target}.${extension}`);
      expect(file.contentType).toBe(type);
      expect((await publicFetch(path + "/download/" + target)).headers.get("Location")).toBe(file.url);
      const installer = await publicFetch(file.url);
      expect(installer.headers.get("Content-Type")).toBe(type);
      expect(installer.headers.get("Content-Disposition")).toBe(`attachment; filename*=UTF-8''${file.filename}`);
      expect(await installer.bytes()).toEqual(new TextEncoder().encode(contents));
    }
    for (const [url, type] of [[zip, "application/zip"], [tar, "application/gzip"]] as const) {
      const archive = await publicFetch(url);
      expect(archive.headers.get("Content-Type")).toBe(type);
      expect(await archive.bytes()).toEqual(new TextEncoder().encode(contents));
    }
  });

  it("bổ sung nền tảng thiếu, vẫn tải được bản trước và không ghi đè hoặc công bố lại bản đã gỡ", async () => {
    await publish(manifest("4.0.0"));
    const body = manifest("4.0.1");
    const auth = "Bearer " + (await token(body.tag, { event_name: "workflow_dispatch" }));
    const partial = await (await publish({ ...body, assets: body.assets.slice(0, 1) }, auth)).json<Release>();
    expect(partial.assets).toHaveLength(1);
    const windows = await publicFetch(path + "/download/windows-x64");
    expect(windows.headers.get("Location")).toContain("4.0.0-windows-x64.zip");
    const full = await (await publish(body)).json<Release>();
    expect(full.id).toBe(partial.id);
    expect(full.assets).toHaveLength(3);
    expect(full.assets).toContainEqual(partial.assets[0]);
    expect(full.publishedAt).toBe(partial.publishedAt);
    expect((await publish({ ...body, assets: [{ ...body.assets[0]!, sha256: "0".repeat(64) }] })).status).toBe(409);
    await admin("PATCH", `/apps/${app}/releases/${full.id}`, { status: "draft" });
    expect((await publish(body)).status).toBe(409);
  });
  it("không chiếm phiên bản do CMS tạo", async () => {
    await admin("POST", "/apps/emotion-studio/releases", { version: "5.0.0", channel: "stable", changelog: "" }, 201);
    expect((await publish(manifest("5.0.0"))).status).toBe(409);
    expect(calls).toHaveLength(0);
  });
  it("hai lượt phát hành đan xen chỉ để lại một bộ file", async () => {
    const body = manifest("6.0.0");
    let winner: Release | undefined;
    duringDownload = async () => {
      winner = await (await publish(body)).json<Release>();
    };
    const response = await publish(body);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(winner);
    expect((await env.FILES.list({ prefix: "emotion-studio/github/v6.0.0/" })).objects).toHaveLength(3);
  });
  it("không thêm nền tảng nếu CMS gỡ phiên bản khi đang tải", async () => {
    const body = manifest("7.0.0");
    const partial = await (await publish({ ...body, assets: body.assets.slice(0, 1) })).json<Release>();
    duringDownload = async () => {
      await admin("PATCH", `/apps/${app}/releases/${partial.id}`, { status: "draft" });
    };
    expect((await publish(body)).status).toBe(409);
    const release = await admin<Release>("GET", `/apps/${app}/releases/${partial.id}`);
    expect(release.assets).toEqual(partial.assets);
    expect(release.status).toBe("draft");
    expect((await env.FILES.list({ prefix: "emotion-studio/github/v7.0.0/" })).objects).toHaveLength(1);
  });

  it("từ chối workflow_dispatch trên main bổ sung DMG Intel vào bản đã công bố", async () => {
    const original = manifest("0.1.0");
    const previous = await (await publish(original)).json<Release>();
    expect(previous.assets).toHaveLength(3);
    calls.length = 0;
    const ref = "refs/heads/main";
    const workflow = repo + "/.github/workflows/release.yml@" + ref;
    const branch = await token(original.tag, {
      event_name: "workflow_dispatch",
      ref_type: "branch",
      ref,
      workflow_ref: workflow,
      job_workflow_ref: workflow,
    });
    const extra = { tag: original.tag, changelog: "", assets: [intel("0.1.0")] };
    expect((await publish(extra, "Bearer " + branch)).status).toBe(403);
    expect(calls).toHaveLength(0);
    expect(await admin("GET", `/apps/${app}/releases/${previous.id}`)).toEqual(previous);
  });
});
