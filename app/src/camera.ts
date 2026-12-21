// The live barcode camera, shared by Scan barcodes and Shop mode: the video, the light button,
// the "type the 5-digit code" row, and the loop that keeps reading frames.

import { DuplicateGuard, parseComicBarcode, type ComicBarcode } from './barcode';
import { decode, readAddOnNear } from './decoder';
import { h } from './dom';

/** A short beep, made on the spot so there is no sound file to load. */
export function beeper() {
  let ctx: AudioContext | null = null;
  return {
    /** Call from a tap, so the browser lets the page make sound. */
    unlock() {
      try {
        ctx ??= new AudioContext();
        void ctx.resume();
      } catch {
        ctx = null;
      }
    },
    beep(freq = 1760, ms = 90) {
      if (!ctx) return;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.18, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + ms / 1000);
      osc.connect(gain).connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + ms / 1000);
    },
  };
}

export function cameraProblem(e: unknown): string {
  const name = (e as { name?: string })?.name;
  if (!window.isSecureContext) return 'The camera only works over HTTPS. Open the app from its https:// address.';
  if (!navigator.mediaDevices?.getUserMedia) return 'This browser can\u2019t use the camera. Try Safari or Chrome.';
  if (name === 'NotAllowedError') return 'Camera access was refused. Allow the camera for this site in your browser\u2019s settings, then try again.';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'No camera was found.';
  if (name === 'NotReadableError') return 'The camera is busy in another app. Close it and try again.';
  return `The camera could not start${e instanceof Error ? `: ${e.message}` : '.'}`;
}

export interface Camera {
  video: HTMLVideoElement;
  /** What to do right now: "Hold steady\u2026". */
  status: HTMLElement;
  /** Shown when the barcode is read but its 5-digit code isn't. */
  addOnEntry: HTMLElement;
  /** The Light button, on phones that let the browser use the light. */
  torch: HTMLButtonElement | null;
  /** Starts reading. Call once the video is on the page. */
  start: () => void;
  /** Stops reading for a while, without turning the camera off. */
  pause: (paused: boolean) => void;
  /** Turns the camera off for good. */
  stop: () => void;
}

export interface CameraOptions {
  /** A comic's barcode, once per comic: the same one in view doesn't count again. */
  onBarcode: (barcode: ComicBarcode) => void;
  /** The buttons beside the typed 5-digit code. */
  addLabel: string;
  withoutLabel: string;
  /** The camera was turned off by the phone (another app took it, or the screen locked). */
  onEnded?: () => void;
}

/** Opens the back camera. Throws when it can't (see cameraProblem). */
export async function openCamera(opts: CameraOptions): Promise<Camera> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
  });
  const guard = new DuplicateGuard(4000);

  const video = h('video', { class: 'scanner-video', playsinline: true, muted: true, autoplay: true }) as HTMLVideoElement;
  video.muted = true;
  video.srcObject = stream;
  const track = stream.getVideoTracks()[0];

  let running = true;
  let paused = false;

  let wakeLock: { release(): Promise<void> } | null = null;
  const lockScreen = async () => {
    try {
      wakeLock = await (navigator as Navigator & { wakeLock?: { request(t: 'screen'): Promise<{ release(): Promise<void> }> } })
        .wakeLock?.request('screen') ?? null;
      // Stopped while the request was on its way.
      if (!running) void wakeLock?.release().catch(() => undefined);
    } catch {
      wakeLock = null;
    }
  };
  void lockScreen();
  const onVisible = () => {
    if (document.visibilityState === 'visible') void lockScreen();
  };
  document.addEventListener('visibilitychange', onVisible);

  const status = h('p', { class: 'scanner-status', 'aria-live': 'polite' }, 'Point the camera at a barcode');
  const addOnInput = h('input', {
    inputmode: 'numeric',
    pattern: '[0-9]*',
    maxlength: '5',
    placeholder: '00111',
    autocomplete: 'off',
    'aria-label': 'The 5-digit code beside the barcode',
  }) as HTMLInputElement;
  const addTyped = h('button', { class: 'btn btn--primary', type: 'button' }, opts.addLabel) as HTMLButtonElement;
  const addWithout = h('button', { class: 'btn', type: 'button' }, opts.withoutLabel) as HTMLButtonElement;
  const addOnEntry = h(
    'div',
    { class: 'scanner-addon' },
    h('p', { class: 'scanner-status' }, 'Can\u2019t read the small 5-digit code? Type it:'),
    h('div', { class: 'addon-entry' }, addOnInput, addTyped, addWithout),
  );
  addOnEntry.hidden = true;

  let torchOn = false;
  const caps = (track.getCapabilities?.() ?? {}) as MediaTrackCapabilities & { torch?: boolean };
  const torch = caps.torch
    ? (h(
        'button',
        {
          class: 'btn',
          type: 'button',
          'aria-pressed': 'false',
          onclick: async () => {
            torchOn = !torchOn;
            try {
              await track.applyConstraints({ advanced: [{ torch: torchOn } as MediaTrackConstraintSet] });
              torch!.setAttribute('aria-pressed', String(torchOn));
              torch!.textContent = torchOn ? 'Light off' : 'Light';
            } catch {
              torchOn = false;
            }
          },
        },
        'Light',
      ) as HTMLButtonElement)
    : null;

  // A UPC read without its add-on: say "Hold steady", and after a few seconds offer to go on without it.
  let holding: { barcode: ComicBarcode; since: number } | null = null;
  const closeAddOn = () => {
    holding = null;
    addOnInput.value = '';
    addOnInput.blur();
    addOnEntry.hidden = true;
  };
  const typing = () => document.activeElement === addOnInput || addOnInput.value !== '';
  const accept = (barcode: ComicBarcode, force = false) => {
    if (!guard.accept(barcode.digits) && !force) return;
    opts.onBarcode(barcode);
  };
  addOnInput.addEventListener('input', () => (addOnInput.value = addOnInput.value.replace(/\D/g, '').slice(0, 5)));
  addOnInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') addTyped.click();
  });
  addTyped.addEventListener('click', () => {
    if (!holding) return;
    const typed = parseComicBarcode(holding.barcode.upc, addOnInput.value);
    if (!typed?.addOn) {
      status.textContent = 'Type all 5 digits of the small code.';
      return;
    }
    accept(typed, true);
    closeAddOn();
  });
  addWithout.addEventListener('click', () => {
    if (!holding) return;
    accept(holding.barcode, true);
    closeAddOn();
  });

  // Read frames as fast as the reader keeps up, at most about 8 a second.
  const read = async () => {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    const MAX_SIDE = 1280;
    let lastNoAddOn = 0;
    let lastCloser = 0;
    while (running) {
      const started = performance.now();
      if (!paused && video.readyState >= 2 && document.visibilityState === 'visible' && video.videoWidth) {
        const scale = Math.min(1, MAX_SIDE / Math.max(video.videoWidth, video.videoHeight));
        canvas.width = Math.round(video.videoWidth * scale);
        canvas.height = Math.round(video.videoHeight * scale);
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        try {
          const codes = await decode(ctx.getImageData(0, 0, canvas.width, canvas.height));
          if (!running) break;
          const parsed = codes.map((c) => ({ code: c, barcode: parseComicBarcode(c.text, c.addOn) }));
          let full = parsed.flatMap((p) => (p.barcode?.addOn ? [p.barcode] : []));
          const bareHit = parsed.find((p) => p.barcode && !p.barcode.addOn);
          // Only the UPC: look again, closer, at full camera resolution, for the small code.
          if (!full.length && bareHit && performance.now() - lastCloser > 350) {
            lastCloser = performance.now();
            const near = await readAddOnNear(
              video,
              video.videoWidth,
              video.videoHeight,
              bareHit.code.box.map((p) => ({ x: p.x / scale, y: p.y / scale })),
            ).catch(() => null);
            if (!running) break;
            const closer = near && parseComicBarcode(near.text, near.addOn);
            if (closer?.addOn && closer.upc === bareHit.barcode!.upc) full = [closer];
          }
          const bare = bareHit?.barcode ?? null;
          if (paused) {
            // Paused while this frame was being read: let it go.
          } else if (full.length) {
            full.forEach((b) => accept(b));
            if (!typing()) closeAddOn();
          } else if (bare) {
            // Only the UPC: keep that comic from counting twice, and wait for the add-on.
            if (guard.touchUpc(bare.upc)) {
              // Just counted; it's still in view.
              lastNoAddOn = Date.now();
            } else {
              if (!holding || holding.barcode.upc !== bare.upc) {
                if (!typing()) holding = { barcode: bare, since: Date.now() };
              }
              lastNoAddOn = Date.now();
              status.textContent = 'Hold steady\u2026 reading the small 5-digit code';
              if (holding && Date.now() - holding.since > 3000) addOnEntry.hidden = false;
            }
          } else if (codes.length && parsed.every((b) => !b.barcode)) {
            status.textContent = 'That isn\u2019t a comic\u2019s barcode';
          } else if (Date.now() - lastNoAddOn > 2500) {
            status.textContent = 'Point the camera at a barcode';
            if (holding && Date.now() - lastNoAddOn > 6000 && !typing()) closeAddOn();
          }
        } catch (e) {
          console.error('barcode reader failed', e);
          status.textContent = 'The barcode reader failed to load. Check your connection and try again.';
          await new Promise((r) => setTimeout(r, 2000));
        }
      }
      const spent = performance.now() - started;
      await new Promise((r) => setTimeout(r, Math.max(16, 120 - spent)));
    }
  };

  track.addEventListener('ended', () => running && opts.onEnded?.());

  return {
    video,
    status,
    addOnEntry,
    torch,
    start: () => void read(),
    pause: (p) => (paused = p),
    stop: () => {
      if (!running) return;
      running = false;
      stream.getTracks().forEach((t) => t.stop());
      void wakeLock?.release().catch(() => undefined);
      document.removeEventListener('visibilitychange', onVisible);
    },
  };
}
