let ctx: AudioContext | null = null;

/** A short two-tone chime via WebAudio (no asset). Best-effort: autoplay
 *  policies / missing audio just no-op. */
export function chime(): void {
  try {
    ctx = ctx ?? new AudioContext();
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = "sine";
    o.frequency.value = 880;
    g.gain.value = 0.0001;
    o.connect(g);
    g.connect(ctx.destination);
    const t = ctx.currentTime;
    g.gain.exponentialRampToValueAtTime(0.18, t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.3);
    o.start(t);
    o.stop(t + 0.31);
  } catch {
    /* ignore */
  }
}

const SOUND_KEY = "hub_sound";
export function soundEnabled(): boolean {
  return localStorage.getItem(SOUND_KEY) !== "0";
}
export function setSoundEnabled(on: boolean): void {
  localStorage.setItem(SOUND_KEY, on ? "1" : "0");
}
