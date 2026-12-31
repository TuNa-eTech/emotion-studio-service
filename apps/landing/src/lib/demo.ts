// Chỉ lấy mã video từ link chia sẻ. Không nhúng trực tiếp địa chỉ do người cấu hình nhập.
function youtubeId(link: string) {
  const url = new URL(link);
  const host = url.hostname.replace(/^(www|m)\./, "");
  let id: string | null | undefined;
  if (host === "youtu.be") {
    id = url.pathname.slice(1);
  } else if (host === "youtube.com" || host === "youtube-nocookie.com") {
    id = url.pathname === "/watch"
      ? url.searchParams.get("v")
      : url.pathname.match(/^\/(?:embed|shorts|live)\/([^/]+)\/?$/)?.[1];
  }
  if (!id || !/^[-\w]{11}$/.test(id)) throw new Error("PUBLIC_DEMO_YOUTUBE_URL phải là link video YouTube");
  return id;
}

const defaultDemo = "https://youtu.be/GQUjRoc2AUo";
const id = youtubeId(import.meta.env.PUBLIC_DEMO_YOUTUBE_URL?.trim() || defaultDemo);

export const demo = {
  link: "https://www.youtube.com/watch?v=" + id,
  embed: "https://www.youtube-nocookie.com/embed/" + id + "?autoplay=1&playsinline=1&rel=0",
  title: "Emotion Studio walkthrough",
};
