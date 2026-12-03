import type { VisualizerMode } from "./settings";

const BAR_COUNT = 48;
const FFT_SIZE = 4096;

export function createVisualizerCanvas(
  canvas: HTMLCanvasElement,
  analyser: AnalyserNode,
  mode: () => VisualizerMode,
) {
  const context = canvas.getContext("2d");
  if (!context) return;
  analyser.fftSize = FFT_SIZE;
  const spectrum = new Uint8Array(analyser.frequencyBinCount);
  const sampleRate = analyser.context.sampleRate;
  const waveform = new Uint8Array(Math.min(FFT_SIZE, Math.round(sampleRate * 0.025)));
  const lowHz = 30;
  const highHz = Math.min(18_000, sampleRate / 2);
  const frequencyBins = Array.from({ length: BAR_COUNT + 1 }, (_, index) => {
    const hz = lowHz * (highHz / lowHz) ** (index / BAR_COUNT);
    return Math.round((hz * FFT_SIZE) / sampleRate);
  });

  let width = 0;
  let height = 0;
  let dpr = 0;
  let color = "";
  function readColor() {
    color = getComputedStyle(canvas).color;
  }
  const resize = () => {
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    dpr = Math.min(window.devicePixelRatio || 1, 3);
    const pixelsWide = Math.round(width * dpr);
    const pixelsHigh = Math.round(height * dpr);
    if (canvas.width !== pixelsWide) canvas.width = pixelsWide;
    if (canvas.height !== pixelsHigh) canvas.height = pixelsHigh;
    if (width && height) context.setTransform(pixelsWide / width, 0, 0, pixelsHigh / height, 0, 0);
  };
  const resizeObserver =
    typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(resize);
  resizeObserver?.observe(canvas);
  if (!resizeObserver) window.addEventListener("resize", resize);
  const themeObserver = new MutationObserver(readColor);
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  readColor();
  resize();

  return {
    draw() {
      if (dpr !== Math.min(window.devicePixelRatio || 1, 3)) resize();
      if (!width || !height) return;
      context.clearRect(0, 0, width, height);
      if (mode() === "spectrum") {
        analyser.getByteFrequencyData(spectrum);
        context.fillStyle = color;
        const step = width / BAR_COUNT;
        const gap = Math.min(2, step * 0.3);
        for (let index = 0; index < BAR_COUNT; index++) {
          const start = frequencyBins[index]!;
          const end = Math.max(start + 1, frequencyBins[index + 1]!);
          let peak = 0;
          for (let bin = start; bin < end; bin++) peak = Math.max(peak, spectrum[bin]!);
          const barHeight = Math.max(1, (peak / 255) * height);
          context.fillRect(index * step, height - barHeight, step - gap, barHeight);
        }
      } else {
        analyser.getByteTimeDomainData(waveform);
        context.strokeStyle = color;
        context.lineWidth = 1.5;
        context.beginPath();
        const spacing = width / (waveform.length - 1);
        for (let index = 0; index < waveform.length; index++) {
          const y = (1 - waveform[index]! / 256) * height;
          if (index === 0) context.moveTo(0, y);
          else context.lineTo(index * spacing, y);
        }
        context.stroke();
      }
    },
    dispose() {
      resizeObserver?.disconnect();
      if (!resizeObserver) window.removeEventListener("resize", resize);
      themeObserver.disconnect();
      canvas.width = 0;
      canvas.height = 0;
    },
  };
}
