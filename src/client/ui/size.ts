/**
 * Report the CSS size of a canvas and the device pixel ratio, now and after each change.
 * Give the canvas a CSS size. Without one, a new bitmap size changes the layout and starts a loop.
 */
export function observeCanvas(
  canvas: HTMLCanvasElement,
  resize: (size: { width: number; height: number; ratio: number }) => void,
  options: { maxRatio?: number } = {},
): () => void {
  const { maxRatio = 2 } = options;
  if (!Number.isFinite(maxRatio) || maxRatio < 1) {
    throw new RangeError("Use a finite maxRatio of at least 1.");
  }
  let last = { width: 0, height: 0, ratio: 0 };
  function update() {
    const { clientWidth: width, clientHeight: height } = canvas;
    const ratio = Math.min(devicePixelRatio, maxRatio);
    if (!width || !height) return;
    if (width === last.width && height === last.height && ratio === last.ratio) return;
    last = { width, height, ratio };
    resize({ width, height, ratio });
  }
  // Run the first callback before anything is registered, so an error leaves nothing behind.
  update();

  const controller = new AbortController();
  const { signal } = controller;
  function watchRatio() {
    // A query matches one ratio, so each change needs a new query.
    matchMedia(`(resolution: ${devicePixelRatio}dppx)`).addEventListener(
      "change",
      () => {
        watchRatio();
        update();
      },
      { once: true, signal },
    );
  }
  watchRatio();
  const observer = new ResizeObserver(update);
  observer.observe(canvas);
  return () => {
    controller.abort();
    observer.disconnect();
  };
}
