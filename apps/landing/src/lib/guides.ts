import { getCollection } from "astro:content";

const guides = [
  {
    id: "edit-video-with-ai-chat",
    data: {
      title: "How to edit a video with AI chat by marking a frame",
      excerpt: "Circle a detail in Preview, ask your AI agent to move a title and check the result at the same frame in Emotion Studio.",
      topic: "AI editing",
      image: "/reel/orbit.webp",
      publishedAt: "2026-12-28",
    },
  },
  {
    id: "reframe-video-for-shorts",
    data: {
      title: "How to reframe a 16:9 video for YouTube Shorts",
      excerpt: "Turn a widescreen edit into a 9:16 video. Keep your subject in frame, check the Shorts safe zones and export at 1080 × 1920.",
      topic: "Vertical video",
      image: "/reel/sun.webp",
      publishedAt: "2026-12-28",
    },
  },
  {
    id: "export-4k-mp4",
    data: {
      title: "How to export a 4K MP4 without signing in",
      excerpt: "Export a full timeline or a short test clip for free in Emotion Studio. Choose a resolution, compare quality settings and check the file on your computer.",
      topic: "Local export",
      image: "/reel/peak.webp",
      publishedAt: "2026-12-28",
    },
  },
] as const;

/** Bài đã đăng trong CMS được ưu tiên nếu trùng đường dẫn với hướng dẫn có sẵn. */
export async function getBlogEntries() {
  const posts = (await getCollection("blog")).sort((a, b) => a.data.order - b.data.order);
  const published = new Set(posts.map(({ id }) => id));
  return [...posts, ...guides.filter(({ id }) => !published.has(id))];
}
