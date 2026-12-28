const reel = document.querySelector<HTMLDialogElement>("#reel")!;
const video = reel.querySelector("video")!;
const error = reel.querySelector<HTMLElement>('[role="alert"]')!;

// Chỉ tải video thật khi người xem mở phim. Thanh điều khiển gốc hỗ trợ tua và toàn màn hình.
document.querySelector<HTMLElement>("[data-watch]")!.addEventListener("click", async event => {
  if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button) return;
  event.preventDefault();
  reel.showModal();
  video.currentTime = 0;
  error.hidden = true;
  try {
    await video.play();
  } catch {
    if (video.error) error.hidden = false;
  }
});

video.addEventListener("error", () => { error.hidden = false; });
reel.addEventListener("close", () => video.pause());
document.addEventListener("visibilitychange", () => {
  if (document.hidden) video.pause();
});
