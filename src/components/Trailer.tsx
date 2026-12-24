"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { shareLink, sharedNote } from "@/lib/share-link";
import type { Lang } from "@/lib/stories";

// A "movie trailer" made in the browser from the preview frames: title card, the 5 scenes with
// slow Ken Burns camera moves and captions, an end card, and a little generated soundtrack.
// Scenes that have an AI-animated clip play the clip instead of the still. With a clip for every
// scene it becomes the studio cut of the movie (`film`), which ends with "The End".
// Sound: the story's soundtrack if it has one (else a little generated tune), plus a narrator
// line per scene when the studio has recorded one; the music dips under the narrator.
// It's drawn on a <canvas>, and can be recorded to a video file with MediaRecorder.

export type TrailerFrame = { url: string; caption: string; clip?: string; voice?: string };

const WORDS = {
  en: {
    presents: "PRESENTS",
    title: (t: string) => `in ${t}`,
    end: "The End",
    starring: (n: string) => `Starring ${n}`,
    host: (h: string) => `Make one for your little hero at ${h}`,
  },
  ru: {
    presents: "ПРЕДСТАВЛЯЕТ",
    title: (t: string) => `в фильме «${t}»`,
    end: "Конец",
    starring: (n: string) => `В главной роли: ${n}`,
    host: (h: string) => `Фильм для вашего героя: ${h}`,
  },
} as const;

type Props = {
  brand: string;
  storyTitle: string;
  childName: string;
  avatarUrl?: string;
  frames: TrailerFrame[];
  film?: boolean;
  /** The story's soundtrack (an audio file); without it a little tune is generated. */
  music?: string;
  /** Language of the title and end cards (the captions come already written). */
  lang?: Lang;
  /** The short preview's cliffhanger (the frames test, task 11), shown on the end card under "To be continued". */
  question?: string;
  /**
   * Task 13: saves the trailer as a video made on our server. Gets the trailer's layers and soundtrack, sends them
   * and resolves to the private link of the video (it works on any device, the page may be closed meanwhile).
   */
  onExport?: (form: FormData) => Promise<string>;
  onClose: () => void;
};

const VOICE_IN = 0.5; // the narrator starts this long after the scene starts
const MUSIC = 0.5; // soundtrack level, and under the narrator
const MUSIC_UNDER = 0.16;

async function loadAudio(url: string): Promise<AudioBuffer | null> {
  try {
    const r = await fetch(readable(url), { mode: "cors", signal: AbortSignal.timeout(60_000) });
    if (!r.ok) return null;
    // AudioBuffers aren't tied to a context, so decode offline and play them in the live one later.
    return await new OfflineAudioContext(2, 44_100, 44_100).decodeAudioData(await r.arrayBuffer());
  } catch {
    return null;
  }
}

/** Schedule the soundtrack and the narrator from the start of the movie. Returns the bus (disconnect to silence) and the sources. */
function scheduleSoundtrack(
  ctx: BaseAudioContext,
  outputs: AudioNode[],
  a: { music: AudioBuffer | null; voices: (AudioBuffer | null)[]; starts: number[] },
  total: number,
): { bus: GainNode; sources: AudioScheduledSourceNode[] } {
  const t0 = ctx.currentTime + 0.05;
  const sources: AudioScheduledSourceNode[] = [];
  const voiceAt = a.voices.flatMap((v, i) => (v ? [{ v, at: t0 + a.starts[i] + VOICE_IN }] : []));

  let bus: GainNode;
  if (a.music) {
    bus = ctx.createGain();
    outputs.forEach((o) => bus.connect(o));
    const level = ctx.createGain();
    level.connect(bus);
    const g = level.gain;
    g.setValueAtTime(0.0001, t0);
    g.linearRampToValueAtTime(MUSIC, t0 + 1.5);
    for (const { v, at } of voiceAt) {
      g.setTargetAtTime(MUSIC_UNDER, at - 0.35, 0.12);
      g.setTargetAtTime(MUSIC, at + v.duration + 0.25, 0.4);
    }
    g.setTargetAtTime(0.0001, t0 + total - 2.6, 0.6);
    const src = ctx.createBufferSource();
    src.buffer = a.music;
    src.loop = a.music.duration < total;
    src.connect(level);
    src.start(t0);
    src.stop(t0 + total + 0.5);
    sources.push(src);
  } else {
    bus = scheduleMusic(ctx, outputs, total);
  }
  for (const { v, at } of voiceAt) {
    const src = ctx.createBufferSource();
    src.buffer = v;
    outputs.forEach((o) => src.connect(o));
    src.start(at);
    sources.push(src);
  }
  return { bus, sources };
}

const W = 1280;
const H = 720;
const INTRO = 3.4;
const SCENE = 4.6;
const FADE = 0.8;
const OUTRO = 4.2;

const clamp = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
const ease = (x: number) => {
  const c = clamp(x);
  return c * c * (3 - 2 * c);
};

function loadImage(url: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.decoding = "async";
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

// Clips are downloaded whole before playing, so playback (and recording) never stalls on the network.
// They're fetched with CORS and played from a blob URL, so the canvas stays exportable.
async function loadClip(url: string): Promise<HTMLVideoElement | null> {
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  video.crossOrigin = "anonymous";
  try {
    const r = await fetch(readable(url), { mode: "cors", signal: AbortSignal.timeout(90_000) });
    if (!r.ok) throw new Error(`clip ${r.status}`);
    video.src = URL.createObjectURL(await r.blob());
  } catch {
    video.src = url; // stream it instead
  }
  const ok = await new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(video.readyState >= 2), 30_000);
    video.onloadeddata = () => {
      clearTimeout(timer);
      resolve(true);
    };
    video.onerror = () => {
      clearTimeout(timer);
      resolve(false);
    };
  });
  if (ok && Number.isFinite(video.duration) && video.duration > 1) return video;
  releaseClip(video);
  return null;
}

function releaseClip(video: HTMLVideoElement) {
  video.pause();
  if (video.src.startsWith("blob:")) URL.revokeObjectURL(video.src);
  video.removeAttribute("src");
  video.load();
}

// Deterministic star field so replays and recordings look the same.
const STARS = Array.from({ length: 90 }, (_, i) => {
  const r = (n: number) => {
    const x = Math.sin(i * 12.9898 + n * 78.233) * 43758.5453;
    return x - Math.floor(x);
  };
  return { x: r(1) * W, y: r(2) * H, s: 0.6 + r(3) * 1.8, p: r(4) * Math.PI * 2 };
});

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** Draw `img` (a picture or a video frame) covering the box, zoomed by `scale` and panned by `panX` in [-1, 1]. */
function cover(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement | HTMLVideoElement,
  box: { x: number; y: number; w: number; h: number },
  scale = 1,
  panX = 0,
) {
  const ir = "videoWidth" in img ? img.videoWidth / img.videoHeight : img.width / img.height;
  const br = box.w / box.h;
  let dw: number, dh: number;
  if (ir > br) {
    dh = box.h * scale;
    dw = dh * ir;
  } else {
    dw = box.w * scale;
    dh = dw / ir;
  }
  const slackX = dw - box.w;
  const x = box.x - slackX / 2 + (panX * slackX) / 2;
  const y = box.y - (dh - box.h) / 2;
  ctx.drawImage(img, x, y, dw, dh);
}

function wrap(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/)) {
    const test = line ? `${line} ${word}` : word;
    if (line && ctx.measureText(test).width > maxWidth) {
      lines.push(line);
      line = word;
    } else line = test;
  }
  if (line) lines.push(line);
  return lines;
}

function fitFont(ctx: CanvasRenderingContext2D, text: string, weight: number, size: number, family: string, maxWidth: number) {
  let s = size;
  do {
    ctx.font = `${weight} ${s}px ${family}`;
    s -= 4;
  } while (ctx.measureText(text).width > maxWidth && s > 24);
}

/**
 * A scene's caption layer: the dark band at the bottom, the brand mark and the caption. Drawn over the picture in the
 * player, and alone on a transparent canvas for the server-made video (task 13), which fades it in the same way.
 */
function paintCaption(ctx: CanvasRenderingContext2D, fam: string, brand: string, caption: string, alpha: number, captionAlpha: number) {
  ctx.globalAlpha = alpha;
  const g = ctx.createLinearGradient(0, H * 0.5, 0, H);
  g.addColorStop(0, "rgba(13,8,38,0)");
  g.addColorStop(1, "rgba(13,8,38,0.88)");
  ctx.fillStyle = g;
  ctx.fillRect(0, H * 0.5, W, H * 0.5);

  ctx.globalAlpha = alpha * 0.8;
  ctx.textAlign = "right";
  ctx.fillStyle = "#fff";
  ctx.font = `700 22px ${fam}`;
  ctx.shadowColor = "rgba(0,0,0,0.5)";
  ctx.shadowBlur = 8;
  ctx.fillText(`🎬 ${brand}`, W - 36, 50);

  ctx.globalAlpha = alpha * captionAlpha;
  ctx.textAlign = "center";
  ctx.font = `700 46px ${fam}`;
  const lines = wrap(ctx, caption, W - 160).slice(0, 3);
  lines.forEach((line, j) => ctx.fillText(line, W / 2, H - 52 - (lines.length - 1 - j) * 58));
  ctx.shadowBlur = 0;
}

/** 16-bit mono WAV of a rendered soundtrack (the server mixes it under the video as it is). */
function wavOf(buf: AudioBuffer): Blob {
  const data = buf.getChannelData(0);
  const out = new DataView(new ArrayBuffer(44 + data.length * 2));
  const text = (at: number, t: string) => [...t].forEach((ch, i) => out.setUint8(at + i, ch.charCodeAt(0)));
  text(0, "RIFF");
  out.setUint32(4, 36 + data.length * 2, true);
  text(8, "WAVE");
  text(12, "fmt ");
  out.setUint32(16, 16, true);
  out.setUint16(20, 1, true); // PCM
  out.setUint16(22, 1, true); // mono
  out.setUint32(24, buf.sampleRate, true);
  out.setUint32(28, buf.sampleRate * 2, true);
  out.setUint16(32, 2, true);
  out.setUint16(34, 16, true);
  text(36, "data");
  out.setUint32(40, data.length * 2, true);
  for (let i = 0; i < data.length; i++) out.setInt16(44 + i * 2, Math.max(-1, Math.min(1, data[i])) * 0x7fff, true);
  return new Blob([out.buffer], { type: "audio/wav" });
}

/** A clip's or a narration's address the page may read into memory (our media route streams files of our bucket). */
const readable = (url: string) => (url.startsWith("/api/media?") ? `${url}&stream=1` : url);

/** The stored reference behind a picture's or clip's address (our media route), or the provider's address itself. */
function refOf(url: string): string {
  if (url.startsWith("/api/media?")) return new URLSearchParams(url.slice(url.indexOf("?") + 1)).get("ref") ?? "";
  return url;
}

const canvasBlob = (c: HTMLCanvasElement, type: string, quality?: number) =>
  new Promise<Blob>((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error("canvas"))), type, quality));

/** The soundtrack's sample rate in the server-made video: plenty for music and a narrator, small to send. */
const EXPORT_RATE = 22_050;

function scheduleMusic(ctx: BaseAudioContext, outputs: AudioNode[], duration: number): GainNode {
  const master = ctx.createGain();
  const t0 = ctx.currentTime + 0.05;
  master.gain.setValueAtTime(0.0001, t0);
  master.gain.exponentialRampToValueAtTime(0.55, t0 + 1.2);
  master.gain.setValueAtTime(0.55, t0 + duration - 2.5);
  master.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
  outputs.forEach((o) => master.connect(o));

  const tone = ctx.createBiquadFilter();
  tone.type = "lowpass";
  tone.frequency.value = 2600;
  const delay = ctx.createDelay(1);
  delay.delayTime.value = 0.375;
  const feedback = ctx.createGain();
  feedback.gain.value = 0.3;
  const wet = ctx.createGain();
  wet.gain.value = 0.3;
  tone.connect(master);
  tone.connect(delay);
  delay.connect(feedback).connect(delay);
  delay.connect(wet).connect(master);

  const hz = (n: number) => 440 * Math.pow(2, (n - 69) / 12);
  const note = (n: number, start: number, len: number, type: OscillatorType, vol: number) => {
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = type;
    o.frequency.value = hz(n);
    g.gain.setValueAtTime(0.0001, start);
    g.gain.exponentialRampToValueAtTime(vol, start + 0.03);
    g.gain.exponentialRampToValueAtTime(0.0001, start + len);
    o.connect(g).connect(tone);
    o.start(start);
    o.stop(start + len + 0.05);
  };

  // C – G – Am – F, a warm "once upon a time" loop with a music-box arpeggio.
  const chords = [
    [60, 64, 67],
    [55, 59, 62],
    [57, 60, 64],
    [53, 57, 60],
  ];
  const bar = 2.4;
  const pattern = [0, 1, 2, 1, 0, 2, 1, 2];
  for (let b = 0; b * bar < duration; b++) {
    const s = t0 + b * bar;
    const c = chords[b % 4];
    c.forEach((n) => note(n - 12, s, bar * 1.1, "triangle", 0.05));
    note(c[0] - 24, s, bar, "sine", 0.12);
    if (b > 0) pattern.forEach((p, i) => note(c[p] + 12, s + (i * bar) / 8, 0.6, "sine", 0.045));
  }
  return master;
}

function pickMime(): string | undefined {
  if (typeof MediaRecorder === "undefined") return undefined;
  return [
    "video/mp4;codecs=avc1.42E01E,mp4a.40.2",
    "video/mp4",
    "video/webm;codecs=vp9,opus",
    "video/webm;codecs=vp8,opus",
    "video/webm",
  ].find((m) => MediaRecorder.isTypeSupported(m));
}

type Rec = { state: "idle" | "recording" | "done" | "error"; file?: File; url?: string };

type Assets = {
  avatar: HTMLImageElement | null;
  frames: (HTMLImageElement | null)[];
  clips: (HTMLVideoElement | null)[];
  voices: (AudioBuffer | null)[];
  music: AudioBuffer | null;
  family: string;
  /** When each scene starts, how long it holds the screen (the crossfade comes on top), and when the end card starts. */
  starts: number[];
  durs: number[];
  outroAt: number;
};

export default function Trailer({
  brand,
  storyTitle,
  childName,
  avatarUrl,
  frames: initialFrames,
  film = false,
  music,
  lang = "en",
  question,
  onExport,
  onClose,
}: Props) {
  const words = WORDS[lang];
  // Snapshot the frames on open, so a clip finishing in the background doesn't restart the show.
  const [frames] = useState(initialFrames);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const assets = useRef<Assets | null>(null);
  const clock = useRef({ offset: 0, start: 0, running: false });
  const raf = useRef(0);
  const audio = useRef<{
    ctx: AudioContext;
    speaker: GainNode;
    recDest: MediaStreamAudioDestinationNode;
    music?: GainNode;
    sources?: AudioScheduledSourceNode[];
  } | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const lastUi = useRef(0);

  const [ready, setReady] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [ended, setEnded] = useState(false);
  const [progress, setProgress] = useState(0);
  const [muted, setMuted] = useState(false);
  const [rec, setRec] = useState<Rec>({ state: "idle" });
  const [canRecord, setCanRecord] = useState(false);
  const [exp, setExp] = useState<{ state: "idle" | "sending" | "done" | "error"; url?: string; error?: string; note?: string }>({ state: "idle" });

  const [total, setTotal] = useState(INTRO + frames.length * SCENE + OUTRO);
  const host = typeof window === "undefined" ? "" : window.location.host;

  const draw = useCallback(
    (t: number) => {
      const ctx = canvasRef.current?.getContext("2d");
      const a = assets.current;
      if (!ctx || !a) return;
      const fam = a.family;
      ctx.globalAlpha = 1;
      ctx.fillStyle = "#0d0826";
      ctx.fillRect(0, 0, W, H);

      const backdrop = (alpha: number, time: number) => {
        ctx.globalAlpha = alpha;
        const g = ctx.createLinearGradient(0, 0, W, H);
        g.addColorStop(0, "#1a1048");
        g.addColorStop(1, "#5b21b6");
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, W, H);
        ctx.fillStyle = "#fff";
        for (const s of STARS) {
          ctx.globalAlpha = alpha * (0.35 + 0.65 * Math.abs(Math.sin(time * 1.3 + s.p)));
          ctx.beginPath();
          ctx.arc(s.x, s.y, s.s, 0, Math.PI * 2);
          ctx.fill();
        }
      };

      const portrait = (alpha: number, cx: number, cy: number, w: number, h: number, scale: number) => {
        if (!a.avatar) return;
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.translate(cx, cy);
        ctx.scale(scale, scale);
        ctx.shadowColor = "rgba(255, 90, 54, 0.65)";
        ctx.shadowBlur = 60;
        ctx.fillStyle = "#fff";
        roundRect(ctx, -w / 2, -h / 2, w, h, 30);
        ctx.fill();
        ctx.shadowBlur = 0;
        roundRect(ctx, -w / 2 + 8, -h / 2 + 8, w - 16, h - 16, 24);
        ctx.clip();
        cover(ctx, a.avatar, { x: -w / 2 + 8, y: -h / 2 + 8, w: w - 16, h: h - 16 });
        ctx.restore();
      };

      const gradientText = (text: string, x: number, y: number) => {
        const m = ctx.measureText(text);
        const left = ctx.textAlign === "center" ? x - m.width / 2 : x;
        const g = ctx.createLinearGradient(left, 0, left + m.width, 0);
        g.addColorStop(0, "#ffb199");
        g.addColorStop(0.5, "#ff5a36");
        g.addColorStop(1, "#ff2e7e");
        ctx.fillStyle = g;
        ctx.fillText(text, x, y);
      };

      const intro = (alpha: number, u: number) => {
        backdrop(alpha, u);
        const hasAvatar = !!a.avatar;
        const ap = ease(u / 0.9);
        portrait(alpha * ap, 330, H / 2, 340, 450, 0.9 + 0.1 * ap);
        const x = hasAvatar ? 560 : W / 2;
        ctx.textAlign = hasAvatar ? "left" : "center";
        ctx.textBaseline = "alphabetic";
        ctx.globalAlpha = alpha * ease((u - 0.4) / 0.6);
        ctx.fillStyle = "rgba(255,255,255,0.75)";
        ctx.font = `700 28px ${fam}`;
        ctx.fillText(`${brand.toUpperCase()} ${words.presents}`, x, 250);
        const k = ease((u - 0.9) / 0.7);
        ctx.globalAlpha = alpha * k;
        fitFont(ctx, childName, 700, 120, fam, hasAvatar ? W - x - 60 : W - 160);
        gradientText(childName, x, 380 + (1 - k) * 24);
        ctx.globalAlpha = alpha * ease((u - 1.6) / 0.7);
        ctx.fillStyle = "#fff";
        fitFont(ctx, words.title(storyTitle), 600, 46, fam, hasAvatar ? W - x - 60 : W - 160);
        ctx.fillText(words.title(storyTitle), x, 450);
      };

      const scene = (alpha: number, u: number, i: number) => {
        const img = a.frames[i];
        const clip = a.clips[i];
        const p = clamp(u / (a.durs[i] + FADE));
        ctx.globalAlpha = alpha;
        if (clip && clip.readyState >= 2) {
          // The clip has its own camera move; just a gentle drift on top.
          cover(ctx, clip, { x: 0, y: 0, w: W, h: H }, 1.01 + 0.03 * p);
        } else if (img) {
          const zoomIn = i % 2 === 0;
          cover(ctx, img, { x: 0, y: 0, w: W, h: H }, zoomIn ? 1.04 + 0.12 * p : 1.16 - 0.12 * p, (zoomIn ? -1 : 1) * (p * 2 - 1) * 0.85);
        } else {
          backdrop(alpha, u);
        }
        paintCaption(ctx, fam, brand, frames[i]?.caption ?? "", alpha, ease((u - 0.5) / 0.6));
      };

      const outro = (alpha: number, u: number) => {
        backdrop(alpha, u + 10);
        const k = ease(u / 0.8);
        if (a.avatar) {
          ctx.save();
          ctx.globalAlpha = alpha * k;
          ctx.beginPath();
          ctx.arc(W / 2, 200, 112, 0, Math.PI * 2);
          ctx.fillStyle = "#ff5a36";
          ctx.shadowColor = "rgba(255,46,126,0.7)";
          ctx.shadowBlur = 50;
          ctx.fill();
          ctx.shadowBlur = 0;
          ctx.beginPath();
          ctx.arc(W / 2, 200, 104, 0, Math.PI * 2);
          ctx.clip();
          cover(ctx, a.avatar, { x: W / 2 - 104, y: 96, w: 208, h: 208 }, 1.05);
          ctx.restore();
        }
        ctx.textAlign = "center";
        if (film) {
          ctx.globalAlpha = alpha * ease((u - 0.4) / 0.7);
          fitFont(ctx, words.end, 700, 110, fam, W - 160);
          gradientText(words.end, W / 2, 440);
          ctx.globalAlpha = alpha * ease((u - 1) / 0.6);
          ctx.fillStyle = "#fff";
          fitFont(ctx, words.starring(childName), 600, 44, fam, W - 160);
          ctx.fillText(words.starring(childName), W / 2, 515);
        } else {
          ctx.globalAlpha = alpha * ease((u - 0.4) / 0.6);
          ctx.fillStyle = "rgba(255,255,255,0.75)";
          ctx.font = `700 26px ${fam}`;
          if (question) {
            // The short preview stops on its question: "Can Max save the coral city?" (task 11).
            ctx.fillText("TO BE CONTINUED…", W / 2, 360);
            ctx.globalAlpha = alpha * ease((u - 0.6) / 0.6);
            ctx.fillStyle = "#fff";
            ctx.font = `700 44px ${fam}`;
            const lines = wrap(ctx, question, W - 200).slice(0, 2);
            lines.forEach((line, j) => ctx.fillText(line, W / 2, 418 + j * 54));
            const y = 418 + lines.length * 54 + 52;
            ctx.globalAlpha = alpha * ease((u - 1.1) / 0.6);
            fitFont(ctx, `Find out in ${childName}'s full movie`, 700, 50, fam, W - 160);
            gradientText(`Find out in ${childName}'s full movie`, W / 2, y);
          } else {
            ctx.fillText("TO BE CONTINUED…", W / 2, 380);
            ctx.globalAlpha = alpha * ease((u - 0.8) / 0.6);
            fitFont(ctx, `${childName}'s full movie`, 700, 76, fam, W - 160);
            gradientText(`${childName}'s full movie`, W / 2, 470);
            ctx.fillStyle = "#fff";
            ctx.font = `600 32px ${fam}`;
            ctx.fillText("Narrated · Music · Made just for them", W / 2, 530);
          }
        }
        ctx.fillStyle = "#fff";
        ctx.globalAlpha = alpha * ease((u - 1.6) / 0.6) * 0.7;
        ctx.font = `600 24px ${fam}`;
        ctx.fillText(host ? words.host(host) : brand, W / 2, 650);
      };

      // Segments overlap by FADE seconds; the later one fades in on top.
      const segs: { start: number; dur: number; paint: (alpha: number, u: number) => void }[] = [
        { start: 0, dur: INTRO + FADE, paint: intro },
        ...frames.map((_, i) => ({
          start: a.starts[i],
          dur: a.durs[i] + FADE,
          paint: (al: number, u: number) => scene(al, u, i),
        })),
        { start: a.outroAt, dur: OUTRO + 1, paint: outro },
      ];
      let first = true;
      for (const s of segs) {
        if (t < s.start || t >= s.start + s.dur) continue;
        const u = t - s.start;
        s.paint(first ? 1 : ease(u / FADE), u);
        first = false;
      }
      ctx.globalAlpha = 1;
    },
    [brand, childName, film, frames, host, question, storyTitle, words],
  );

  // Load the pictures and the brand font, then show the title card as the poster.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      // The display font has no Cyrillic, so Russian cards use the body font.
      const font = getComputedStyle(document.documentElement).getPropertyValue(lang === "ru" ? "--font-nunito" : "--font-fredoka").trim();
      const family = font ? `${font}, system-ui, sans-serif` : "system-ui, sans-serif";
      const [avatar, imgs, clips, voices, track] = await Promise.all([
        avatarUrl ? loadImage(avatarUrl) : Promise.resolve(null),
        Promise.all(frames.map((f) => loadImage(f.url))),
        Promise.all(frames.map((f) => (f.clip ? loadClip(f.clip) : Promise.resolve(null)))),
        Promise.all(frames.map((f) => (f.voice ? loadAudio(f.voice) : Promise.resolve(null)))),
        music ? loadAudio(music) : Promise.resolve(null),
      ]);
      await document.fonts?.load(`700 40px ${family}`, lang === "ru" ? "Конец фильма" : "The End").catch(() => undefined);
      if (cancelled) {
        clips.forEach((v) => v && releaseClip(v));
        return;
      }
      // A clip holds the screen for its whole length (its last moment plays under the crossfade),
      // and a scene always lasts until its narrator has finished, holding the clip's last frame.
      const durs = clips.map((v, i) => {
        const base = v ? Math.min(v.duration, 12) - FADE : SCENE;
        const said = voices[i] ? VOICE_IN + voices[i]!.duration + 0.9 : 0;
        return Math.max(base, said);
      });
      const starts = durs.map((_, i) => INTRO + durs.slice(0, i).reduce((x, y) => x + y, 0));
      const outroAt = INTRO + durs.reduce((x, y) => x + y, 0);
      assets.current = { avatar, frames: imgs, clips, voices, music: track, family, starts, durs, outroAt };
      setTotal(outroAt + OUTRO);
      const c = canvasRef.current;
      setCanRecord(!!pickMime() && !!c && typeof c.captureStream === "function");
      draw(INTRO - 0.6);
      setReady(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [avatarUrl, draw, frames, lang, music]);

  // Keep each scene's clip in step with the movie clock: it plays while its scene is on screen.
  const syncClips = useCallback((t: number, running: boolean) => {
    const a = assets.current;
    a?.clips.forEach((v, i) => {
      if (!v) return;
      const u = t - a.starts[i];
      const on = u >= 0 && u < a.durs[i] + FADE;
      const want = Math.min(Math.max(u, 0), v.duration - 0.05);
      if (!on || !running) {
        if (!v.paused) v.pause();
        if (on && Math.abs(v.currentTime - want) > 0.05) v.currentTime = want;
        else if (u < 0 && v.currentTime > 0) v.currentTime = 0;
        return;
      }
      if (Math.abs(v.currentTime - want) > 0.3) v.currentTime = want;
      if (v.paused && u < v.duration - 0.1) v.play().catch(() => undefined);
    });
  }, []);

  const stopLoop = useCallback(() => {
    cancelAnimationFrame(raf.current);
    clock.current.running = false;
  }, []);

  const ensureAudio = useCallback(() => {
    if (audio.current) return audio.current;
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AC) return null;
    const ctx = new AC();
    const speaker = ctx.createGain();
    speaker.connect(ctx.destination);
    const recDest = ctx.createMediaStreamDestination();
    audio.current = { ctx, speaker, recDest };
    return audio.current;
  }, []);

  const startLoop = useCallback(() => {
    cancelAnimationFrame(raf.current);
    const tick = () => {
      const c = clock.current;
      const t = c.offset + (performance.now() - c.start) / 1000;
      syncClips(Math.min(t, total - 0.001), t < total);
      draw(Math.min(t, total - 0.001));
      if (performance.now() - lastUi.current > 120) {
        lastUi.current = performance.now();
        setProgress(Math.min(1, t / total));
      }
      if (t >= total) {
        stopLoop();
        c.offset = total;
        setPlaying(false);
        setEnded(true);
        setProgress(1);
        if (recorder.current?.state === "recording") recorder.current.stop();
        return;
      }
      raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
  }, [draw, stopLoop, syncClips, total]);

  const play = useCallback(
    (fromStart = false) => {
      if (!assets.current) return;
      const au = ensureAudio();
      const c = clock.current;
      if (fromStart || c.offset >= total) c.offset = 0;
      // The soundtrack is scheduled from the start; pausing suspends the audio clock, so it stays in sync.
      if (au && (c.offset === 0 || !au.music)) {
        au.music?.disconnect();
        au.sources?.forEach((x) => {
          try {
            x.stop();
          } catch {
            /* not started */
          }
        });
        const { bus, sources } = scheduleSoundtrack(au.ctx, [au.speaker, au.recDest], assets.current, total);
        au.music = bus;
        au.sources = sources;
      }
      au?.ctx.resume().catch(() => undefined);
      c.start = performance.now();
      c.running = true;
      setPlaying(true);
      setEnded(false);
      startLoop();
    },
    [ensureAudio, startLoop, total],
  );

  const pause = useCallback(() => {
    const c = clock.current;
    if (!c.running || recorder.current?.state === "recording") return;
    c.offset += (performance.now() - c.start) / 1000;
    stopLoop();
    syncClips(c.offset, false);
    audio.current?.ctx.suspend().catch(() => undefined);
    setPlaying(false);
  }, [stopLoop, syncClips]);

  const toggleMute = () => {
    const next = !muted;
    setMuted(next);
    const au = ensureAudio();
    if (au) au.speaker.gain.value = next ? 0 : 1;
  };

  const record = () => {
    const c = canvasRef.current;
    const mime = pickMime();
    const au = ensureAudio();
    if (!c || !mime) return;
    try {
      const stream = c.captureStream(30);
      au?.recDest.stream.getAudioTracks().forEach((t) => stream.addTrack(t));
      const mr = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 6_000_000 });
      const chunks: Blob[] = [];
      mr.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      mr.onstop = () => {
        stream.getVideoTracks().forEach((t) => t.stop());
        const type = (mr.mimeType || mime).split(";")[0];
        const blob = new Blob(chunks, { type });
        // ASCII only: some browsers drop a download name with other letters.
        const safe = childName.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "") || "my";
        const file = new File([blob], `${safe}-${film ? "movie" : "trailer"}.${type.includes("mp4") ? "mp4" : "webm"}`, { type });
        setRec({ state: blob.size > 0 ? "done" : "error", file, url: URL.createObjectURL(blob) });
      };
      recorder.current = mr;
      mr.start(500);
      setRec({ state: "recording" });
      play(true);
    } catch (e) {
      console.error("record failed", e);
      setRec({ state: "error" });
    }
  };

  // Task 13: the trailer as a video file made on our server. The page draws what only it can draw the way the
  // trailer looks (title card, end card, each scene's caption layer) and mixes the soundtrack offline; the server
  // animates the pictures, plays the teaser clip and makes the MP4, whether or not this page stays open.
  const exportVideo = async () => {
    const a = assets.current;
    const c = canvasRef.current;
    if (!a || !c || !onExport) return;
    if (playing) pause();
    setExp({ state: "sending" });
    try {
      const form = new FormData();
      draw(INTRO - 0.6);
      form.append("intro", await canvasBlob(c, "image/jpeg", 0.9), "intro.jpg");
      draw(a.outroAt + OUTRO - 0.05);
      form.append("outro", await canvasBlob(c, "image/jpeg", 0.9), "outro.jpg");
      draw(clock.current.offset > 0 ? Math.min(clock.current.offset, total - 0.001) : INTRO - 0.6); // the player as it was
      const layer = document.createElement("canvas");
      layer.width = W;
      layer.height = H;
      const lc = layer.getContext("2d");
      if (!lc) throw new Error("canvas");
      const segments: object[] = [{ kind: "card", file: "intro", ms: Math.round(INTRO * 1000) }];
      for (let i = 0; i < frames.length; i++) {
        const f = frames[i];
        const ms = Math.round(a.durs[i] * 1000);
        lc.clearRect(0, 0, W, H);
        paintCaption(lc, a.family, brand, f.caption, 1, 1);
        form.append(`o${i}`, await canvasBlob(layer, "image/png"), `o${i}.png`);
        if (a.clips[i] && f.clip) segments.push({ kind: "clip", ref: refOf(f.clip), overlay: `o${i}`, ms });
        else segments.push({ kind: "still", ref: refOf(f.url), overlay: `o${i}`, ms, zoomIn: i % 2 === 0 });
      }
      segments.push({ kind: "card", file: "outro", ms: Math.round(OUTRO * 1000) });
      const off = new OfflineAudioContext(1, Math.ceil(total * EXPORT_RATE), EXPORT_RATE);
      scheduleSoundtrack(off, [off.destination], a, total);
      form.append("audio", wavOf(await off.startRendering()), "audio.wav");
      form.append("plan", JSON.stringify({ segments }));
      setExp({ state: "done", url: await onExport(form) });
    } catch (e) {
      console.error("export failed", e);
      setExp({ state: "error", error: e instanceof Error && e.message !== "canvas" ? e.message : "We couldn't send the trailer. Please try again." });
    }
  };

  const share = async () => {
    if (!rec.file) return;
    try {
      await navigator.share({ files: [rec.file], title: `${childName} ${words.title(storyTitle)}` });
    } catch {
      /* cancelled */
    }
  };

  // The parent may pass a new onClose on every render; don't tear the player down for that.
  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  }, [onClose]);

  // Keyboard, scroll lock and cleanup (on close only).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeRef.current();
    };
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener("keydown", onKey);
      cancelAnimationFrame(raf.current);
      if (recorder.current?.state === "recording") recorder.current.stop();
      audio.current?.ctx.close().catch(() => undefined);
      assets.current?.clips.forEach((v) => v && releaseClip(v));
    };
  }, []);

  useEffect(() => () => void (rec.url && URL.revokeObjectURL(rec.url)), [rec.url]);

  const recording = rec.state === "recording";
  const canShare =
    rec.file && typeof navigator !== "undefined" && typeof navigator.canShare === "function" && navigator.canShare({ files: [rec.file] });

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`${childName}'s ${film ? "movie" : "trailer"}`}
      className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-[#0d0826]/95 px-3 pt-[max(1rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))] backdrop-blur"
    >
      <button
        onClick={onClose}
        aria-label={film ? "Close movie" : "Close trailer"}
        className="absolute top-[max(0.75rem,env(safe-area-inset-top))] right-3 grid h-11 w-11 place-items-center rounded-full bg-white/10 text-2xl text-white hover:bg-white/20"
      >
        ×
      </button>
      <div className="w-full max-w-4xl" style={{ width: "min(100%, calc((100dvh - 11rem) * 16 / 9))" }}>
        <p className={`mb-3 text-center text-lg font-bold text-white ${lang === "ru" ? "font-sans" : "font-display"}`}>
          🎬 {childName} {words.title(storyTitle)}
        </p>
        <div className="relative overflow-hidden rounded-2xl bg-black shadow-2xl ring-1 ring-white/10">
          <canvas
            ref={canvasRef}
            width={W}
            height={H}
            className="block aspect-video w-full"
            onClick={() => (playing ? pause() : play())}
          />
          {!ready && (
            <div className="absolute inset-0 grid place-items-center text-white/80">
              <span className="h-10 w-10 animate-spin rounded-full border-4 border-white/20 border-t-white" />
            </div>
          )}
          {ready && !playing && !ended && (
            <button
              onClick={() => play(ended)}
              aria-label={ended ? "Watch again" : film ? "Play movie" : "Play trailer"}
              className="absolute inset-0 grid place-items-center bg-black/25 transition hover:bg-black/15"
            >
              <span className="grid h-20 w-20 place-items-center rounded-full bg-white/95 pl-1 text-3xl text-[#ff2e7e] shadow-2xl">
                {ended ? "↻" : "▶"}
              </span>
            </button>
          )}
          {recording && (
            <span className="absolute top-3 left-3 flex items-center gap-2 rounded-full bg-black/60 px-3 py-1 text-sm font-bold text-white">
              <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-red-500" /> Saving video…
            </span>
          )}
        </div>
        <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-white/15">
          <div className="h-full rounded-full bg-gradient-to-r from-accent to-accent-2" style={{ width: `${progress * 100}%` }} />
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
          <button
            onClick={() => (playing ? pause() : play(ended))}
            disabled={!ready || recording}
            className="btn min-w-28 bg-white text-foreground"
          >
            {playing ? "❚❚ Pause" : ended ? "↻ Replay" : "▶ Play"}
          </button>
          <button onClick={toggleMute} className="btn bg-white/10 text-white" aria-label={muted ? "Unmute" : "Mute"}>
            {muted ? "🔇" : "🔊"}
          </button>
          {onExport && !film ? (
            exp.state === "done" && exp.url ? (
              <>
                <a href={exp.url} target="_blank" rel="noopener" className="btn btn-primary">
                  🎬 Open your video
                </a>
                <button
                  onClick={async () => {
                    const r = await shareLink(new URL(exp.url!, window.location.href).href, `${childName} ${words.title(storyTitle)}`);
                    setExp((x) => ({ ...x, note: sharedNote(r) }));
                  }}
                  className="btn bg-white text-foreground"
                >
                  Send the link to another device
                </button>
              </>
            ) : (
              <button onClick={exportVideo} disabled={!ready || exp.state === "sending"} className="btn btn-primary">
                {exp.state === "sending" ? "Sending…" : "⬇ Save as video"}
              </button>
            )
          ) : null}
          {(!onExport || film) && canRecord && rec.state !== "done" && (
            <button onClick={record} disabled={!ready || recording} className="btn btn-primary">
              {recording ? `Saving… ${Math.round(progress * 100)}%` : "⬇ Save as video"}
            </button>
          )}
          {rec.state === "done" && rec.file && rec.url && (
            <>
              {canShare && (
                <button onClick={share} className="btn btn-primary">
                  📤 Share video
                </button>
              )}
              <a href={rec.url} download={rec.file.name} className="btn bg-white text-foreground">
                ⬇ Download
              </a>
            </>
          )}
        </div>
        {exp.state === "done" && (
          <p className="mt-3 text-center text-sm text-white/80">
            {exp.note ||
              "Your video is being made on our side (a minute or two). You can close this page: the link shows the video on any device."}
          </p>
        )}
        {exp.state === "error" && <p className="mt-3 text-center text-sm text-white/80">{exp.error}</p>}
        {rec.state === "error" && (
          <p className="mt-3 text-center text-sm text-white/70">This browser couldn&apos;t save the video. Try Chrome or Safari.</p>
        )}
        <p className="mt-3 hidden text-center text-xs font-bold text-white/70 portrait:block sm:portrait:hidden">
          ↻ Turn your phone sideways for a bigger picture
        </p>
        <p className="mt-3 text-center text-xs text-white/50">
          {recording
            ? `Keep this screen open while the ${film ? "movie" : "trailer"} plays: it records in real time.`
            : film
              ? "Studio cut: every scene animated by our AI studio, with music."
              : "A free trailer made from the preview. The full movie is fully animated, narrated and scored."}
        </p>
      </div>
    </div>
  );
}
