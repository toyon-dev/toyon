// Stills of one element of this tab, as the browser painted it. The tab is captured through
// getDisplayMedia and the stream cropped to the element (Region Capture), so a picture holds the
// page's real state and nothing outside the element's box. Chromium only: no other engine captures
// a single tab, and the crop is theirs too.

interface CropTargetStatic {
  fromElement(el: Element): Promise<unknown>;
}

interface CroppableTrack extends MediaStreamTrack {
  cropTo(target: unknown): Promise<void>;
}

/** the options Chromium reads to offer this tab alone, which lib.dom does not list yet */
type TabCaptureOptions = DisplayMediaStreamOptions & { preferCurrentTab: boolean; selfBrowserSurface: "include" };

const cropTargets = () => (globalThis as { CropTarget?: CropTargetStatic }).CropTarget;

/** whether this browser can take a still at all: a secure context in a Chromium that crops */
export const canCapture = () => !!navigator.mediaDevices?.getDisplayMedia && !!cropTargets();

/** what a browser that cannot is told when the picture is asked for */
export const NO_CAPTURE = "this browser cannot take a picture of the preview";

/** `p`, or a rejection saying `late` when it has not settled in `ms` */
const within = <T>(ms: number, late: string, p: Promise<T>) =>
  Promise.race([p, new Promise<never>((_, reject) => setTimeout(() => reject(new Error(late)), ms))]);

/** the next frame the stream paints into `video` */
const nextFrame = (video: HTMLVideoElement) =>
  new Promise<void>((resolve) => video.requestVideoFrameCallback(() => resolve()));

/** a capture that is running: the browser asked once, and stills come off it until it stops */
export interface Capture {
  /** the element as it is painted now, at its own device pixels. Anything of the shell's drawn
   * over the element is in the picture, since the crop is a box and not a subtree. */
  still(): Promise<HTMLCanvasElement>;
  stop(): void;
}

/**
 * Start capturing `el`. The browser asks the person first, and the promise rejects with
 * NotAllowedError when they say no. `onEnd` runs when the capture ends from outside: the person
 * pressed the browser's own stop.
 */
export async function startCapture(el: Element, onEnd: () => void): Promise<Capture> {
  const targets = cropTargets();
  if (!navigator.mediaDevices?.getDisplayMedia || !targets) throw new Error(NO_CAPTURE);
  // read before the capture starts: Chromium can raise the tab's devicePixelRatio while one runs
  const ratio = devicePixelRatio;
  const asked = el.getBoundingClientRect();
  const options: TabCaptureOptions = {
    // The element's own device pixels. The stream is fitted inside the size asked for, so the
    // tab's CSS size gives a soft picture of anything over half the tab; asked for nothing, the
    // default is the screen's size, and for a size well past the tab's Chromium re-renders the
    // page at a higher devicePixelRatio for as long as the capture runs.
    video: {
      displaySurface: "browser",
      width: { ideal: Math.round(asked.width * ratio) },
      height: { ideal: Math.round(asked.height * ratio) },
    },
    audio: false,
    preferCurrentTab: true,
    selfBrowserSurface: "include",
  };
  const stream = await navigator.mediaDevices.getDisplayMedia(options);
  const stop = () => {
    for (const t of stream.getTracks()) t.stop();
  };
  try {
    const track = stream.getVideoTracks()[0] as CroppableTrack | undefined;
    if (!track) throw new Error("the capture has no picture");
    // the dialog can still hand over another tab or a window, and a crop to an element of this
    // document means nothing there
    if (track.getSettings().displaySurface !== "browser" || typeof track.cropTo !== "function")
      throw new Error("only this tab can be captured");
    const video = document.createElement("video");
    video.muted = true;
    // Everything between the person's yes and the first frame, under one clock: a crop asked of
    // a track that has already been played never settles, and a tab that paints nothing sends no
    // frame to start playing on. Cropped before anything plays the stream, for the first reason.
    await within(
      5000,
      "the preview could not be captured; try the mark again",
      (async () => {
        await track.cropTo(await targets.fromElement(el));
        video.srcObject = stream;
        await video.play();
        await nextFrame(video);
      })(),
    );
    // stop() fires no `ended`, so this is only ever the browser's own stop
    track.addEventListener("ended", onEnd);
    return {
      stop,
      async still() {
        // what was painted last is a frame or two behind the page. A page that paints nothing new
        // sends no frame at all, and the one the video holds is then already the page.
        await Promise.race([nextFrame(video), new Promise((resolve) => setTimeout(resolve, 150))]);
        // measured now and not at the start: the browser's own bar over a tab being captured
        // takes its height from the page, and the element is shorter for it
        const box = el.getBoundingClientRect();
        // the element's own device pixels; never drawn up, so a stream that came short stays as it came
        const scale = Math.min(1, (box.width * ratio) / video.videoWidth);
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
        canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
        canvas.getContext("2d")!.drawImage(video, 0, 0, canvas.width, canvas.height);
        return canvas;
      },
    };
  } catch (e) {
    stop();
    throw e;
  }
}

/** a still as the file the composer takes */
export const pngOf = (canvas: HTMLCanvasElement) =>
  new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("could not encode the picture"))), "image/png"),
  );
