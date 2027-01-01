export type Segment = {
  source: HTMLVideoElement | HTMLImageElement;
  start: number;
  length: number;
  shot: number;
};

type Events = {
  onFrame: (segment: Segment, time: number) => void;
  onChange: () => void;
  onError: () => void;
};

// Thời gian trên bàn dựng độc lập với vị trí tương ứng trong tệp nguồn.
// Chỉ tua khi người xem yêu cầu hoặc khi hai cảnh không liền nhau trong tệp.
export class CutPlayer {
  private events: Events;
  private segments: Segment[] = [];
  private index = 0;
  private offset = 0;
  private position = 0;
  private total = 0;
  private active = false;
  private frame = 0;
  private started = 0;
  private pending = new AbortController();

  constructor(events: Events) {
    this.events = events;
  }

  get current() { return this.segments[this.index]; }
  get time() { return this.position; }
  get duration() { return this.total; }
  get playing() { return this.active; }

  setSegments(segments: Segment[], time = 0) {
    this.pause();
    this.pending.abort();
    this.segments = segments.filter(segment => segment.length > 0);
    this.total = this.segments.reduce((sum, segment) => sum + segment.length, 0);
    this.seek(time);
  }

  seek(time: number) {
    const previous = this.current?.source;
    this.position = Math.max(0, Math.min(this.total, time));
    this.offset = 0;
    this.index = 0;
    while (this.index < this.segments.length - 1 && this.position >= this.offset + this.current!.length) {
      this.offset += this.current!.length;
      this.index++;
    }
    if (previous instanceof HTMLVideoElement && previous !== this.current?.source) previous.pause();
    this.activate();
  }

  play() {
    if (this.active || !this.current) return;
    this.active = true;
    if (this.time >= this.total) this.seek(0);
    else this.activate();
    this.events.onChange();
  }

  pause() {
    if (!this.active) return;
    this.active = false;
    cancelAnimationFrame(this.frame);
    const source = this.current?.source;
    if (source instanceof HTMLVideoElement) source.pause();
    this.events.onChange();
  }

  destroy() {
    this.pause();
    this.pending.abort();
  }

  private activate() {
    this.pending.abort();
    this.pending = new AbortController();
    cancelAnimationFrame(this.frame);
    const segment = this.current;
    if (!segment) return;
    const { source, length, start } = segment;
    const { signal } = this.pending;
    const draw = () => this.events.onFrame(segment, this.position);
    const fail = () => {
      if (signal.aborted || !this.active) return;
      this.pause();
      this.events.onError();
    };
    const elapsed = this.position - this.offset;
    source.addEventListener("error", fail, { signal });
    if (source instanceof HTMLVideoElement) {
      // Ở cuối cảnh, giữ khung cuối của cảnh này thay vì lọt sang cảnh tiếp theo.
      const target = start + (length - elapsed < .0001 ? Math.max(0, length - 1 / 24) : elapsed);
      if (!source.error && Math.abs(source.currentTime - target) > .001) source.currentTime = target;
      if (source.seeking || source.readyState < 2) {
        source.addEventListener("seeked", draw, { signal, once: true });
        source.addEventListener("loadeddata", draw, { signal, once: true });
      }
      if (this.active) {
        source.loop = false;
        source.playbackRate = 1;
        source.muted = true;
        source.playsInline = true;
        source.play().catch(fail);
      }
    } else {
      this.started = performance.now() - elapsed * 1000;
      if (!source.complete) source.addEventListener("load", draw, { signal, once: true });
    }
    draw();
    if (this.active) this.frame = requestAnimationFrame(this.tick);
  }

  private tick = () => {
    const segment = this.current!;
    const { source, start, length } = segment;
    const video = source instanceof HTMLVideoElement;
    const elapsed = video ? source.currentTime - start : (performance.now() - this.started) / 1000;
    if (video && (source.seeking || source.readyState < 2) && !source.ended) {
      this.frame = requestAnimationFrame(this.tick);
      return;
    }
    if (elapsed >= length || (video && source.ended)) {
      this.position = this.offset + length;
      const next = this.segments[this.index + 1];
      if (!next) {
        this.pause();
        if (video && !source.ended) this.activate();
        else this.events.onFrame(segment, this.position);
        return;
      }
      if (video && source !== next.source) source.pause();
      this.index++;
      this.offset = this.position;
      if (video && source === next.source && Math.abs(start + length - next.start) < .001) {
        this.position += Math.max(0, elapsed - length);
        this.events.onFrame(next, this.position);
      } else {
        this.activate();
        return;
      }
    } else {
      this.position = this.offset + Math.max(0, elapsed);
      this.events.onFrame(segment, this.position);
    }
    if (this.active) this.frame = requestAnimationFrame(this.tick);
  };
}
