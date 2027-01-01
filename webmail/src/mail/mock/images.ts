/** Draws a small landscape for a "remote" image address, so no request is ever made. */
export function mockImage(url: string): string {
  const seed = [...url].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) >>> 0, 7);
  const hue = seed % 360;
  const ridge = (base: number, height: number, step: number) => {
    const points = Array.from({ length: 9 }, (_, i) => `${i * 70},${base - Math.abs(Math.sin(seed + i * step)) * height}`);
    return `M0,260 L${points.join(' L')} L560,260 Z`;
  };
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 560 260" preserveAspectRatio="xMidYMid slice"><rect width="560" height="260" fill="hsl(${hue} 38% 86%)"/><circle cx="${120 + (seed % 320)}" cy="78" r="30" fill="hsl(${(hue + 40) % 360} 70% 94%)"/><path d="${ridge(180, 90, 1.3)}" fill="hsl(${hue} 26% 66%)"/><path d="${ridge(220, 70, 2.1)}" fill="hsl(${hue} 30% 46%)"/><path d="${ridge(250, 40, 0.8)}" fill="hsl(${hue} 36% 28%)"/></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}
