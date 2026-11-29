import { useEffect, useRef, type RefObject } from 'react';
import { sampleWaveEnvelope } from '../utils/voiceWave';

interface AudioWaveCanvasProps {
  analyserRef: RefObject<AnalyserNode | null>;
}

export function AudioWaveCanvas({ analyserRef }: AudioWaveCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    let cssW = 320;
    let cssH = 40;
    const syncSize = () => {
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      cssW = rect.width;
      cssH = rect.height;
      const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
      canvas.width = Math.round(cssW * dpr);
      canvas.height = Math.round(cssH * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    syncSize();
    const ro =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(syncSize) : null;
    ro?.observe(canvas);
    window.addEventListener('resize', syncSize);

    let binBuffer: Uint8Array<ArrayBuffer> | null = null;
    let smoothedEnergy = 0;
    let rafId = 0;
    const startMs = performance.now();

    const drawRibbon = (
      points: number[],
      timeSec: number,
      phaseShift: number,
      freqCycles: number,
      ampScale: number,
      strokeColor: string,
      fillColor: string | CanvasGradient | null,
      lineWidth: number
    ) => {
      const midY = cssH / 2;
      const maxHalfH = cssH * 0.37 * ampScale;
      const len = points.length;

      const upperY: number[] = new Array(len);
      const lowerY: number[] = new Array(len);

      for (let i = 0; i < len; i++) {
        const u = i / (len - 1);
        const carrier = Math.sin(u * Math.PI * freqCycles - timeSec * 6.2 + phaseShift);
        const harmonic = Math.cos(u * Math.PI * (freqCycles * 0.55) + timeSec * 3.4 - phaseShift);
        const env = points[i];
        const dy = env * maxHalfH * (0.68 * carrier + 0.32 * harmonic);
        upperY[i] = midY - Math.abs(dy) * 0.42 + dy * 0.68;
        lowerY[i] = midY + Math.abs(dy) * 0.42 + dy * 0.32;
      }

      if (fillColor) {
        ctx.beginPath();
        ctx.moveTo(0, midY);
        for (let i = 0; i < len; i++) {
          const x = (i / (len - 1)) * cssW;
          ctx.lineTo(x, upperY[i]);
        }
        for (let i = len - 1; i >= 0; i--) {
          const x = (i / (len - 1)) * cssW;
          ctx.lineTo(x, lowerY[i]);
        }
        ctx.closePath();
        ctx.fillStyle = fillColor;
        ctx.fill();
      }

      ctx.beginPath();
      for (let i = 0; i < len; i++) {
        const x = (i / (len - 1)) * cssW;
        const y = midY + (upperY[i] - lowerY[i]) * 0.52;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = lineWidth;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.stroke();
    };

    const tick = (now: number) => {
      const timeSec = prefersReducedMotion ? 0.5 : (now - startMs) / 1000;
      const analyser = analyserRef.current;
      if (analyser) {
        if (!binBuffer || binBuffer.length !== analyser.frequencyBinCount) {
          binBuffer = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
        }
        analyser.getByteFrequencyData(binBuffer);
      } else {
        binBuffer = null;
      }

      const pointCount = Math.max(48, Math.min(140, Math.round(cssW / 4)));
      const sampled = sampleWaveEnvelope(binBuffer, pointCount, timeSec, smoothedEnergy);
      smoothedEnergy = sampled.energy;

      const isDark = document.documentElement.classList.contains('dark');
      ctx.clearRect(0, 0, cssW, cssH);

      // Soft ambient gradient ribbon
      const grad = ctx.createLinearGradient(0, 0, cssW, 0);
      if (isDark) {
        grad.addColorStop(0, 'rgba(56, 189, 248, 0.05)');
        grad.addColorStop(0.5, 'rgba(59, 130, 246, 0.24)');
        grad.addColorStop(1, 'rgba(56, 189, 248, 0.05)');
      } else {
        grad.addColorStop(0, 'rgba(56, 189, 248, 0.06)');
        grad.addColorStop(0.5, 'rgba(37, 99, 235, 0.16)');
        grad.addColorStop(1, 'rgba(56, 189, 248, 0.06)');
      }

      // Secondary trailing harmonic wave
      drawRibbon(
        sampled.points,
        timeSec,
        1.7,
        5.5,
        0.82,
        isDark ? 'rgba(56, 189, 248, 0.45)' : 'rgba(14, 165, 233, 0.5)',
        grad,
        1.4
      );

      // Tertiary subtle phase wave
      drawRibbon(
        sampled.points,
        timeSec,
        3.2,
        8.5,
        0.65,
        isDark ? 'rgba(147, 197, 253, 0.35)' : 'rgba(99, 102, 241, 0.28)',
        null,
        1.15
      );

      // Primary crisp blue audio wave
      ctx.save();
      ctx.shadowBlur = isDark ? 10 : 7;
      ctx.shadowColor = isDark ? 'rgba(96, 165, 250, 0.45)' : 'rgba(37, 99, 235, 0.32)';
      drawRibbon(
        sampled.points,
        timeSec,
        0,
        7.0,
        1.0,
        isDark ? '#60a5fa' : '#2563eb',
        null,
        2.1
      );
      ctx.restore();

      if (!prefersReducedMotion) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    rafId = window.requestAnimationFrame(tick);

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      ro?.disconnect();
      window.removeEventListener('resize', syncSize);
    };
  }, [analyserRef]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="block w-full h-full pointer-events-none"
    />
  );
}
