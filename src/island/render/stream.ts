import { tileHash, type Tile } from '../map';
import { WHITE, withAlpha } from './palette';

/** CSS-pixel viewport with one deck-shaped hole. Stack clips to exclude even overlapping bridges. */
export function bridgeWaterClip(w: number, h: number, deck: readonly number[]): Path2D {
  const clip = new Path2D();
  clip.rect(0, 0, w, h);
  clip.moveTo(deck[0], deck[1]);
  for (let k = 2; k < deck.length; k += 2) clip.lineTo(deck[k], deck[k + 1]);
  clip.closePath();
  return clip;
}

/** Stream animation belongs beneath the opaque decks in the cached terrain. */
export function drawStreamEffects(
  c: CanvasRenderingContext2D, water: readonly Tile[], iso: (i: number, j: number) => [number, number],
  tw: number, time: number, cover: number, bridgeClips: readonly Path2D[],
) {
  const hw = tw / 2;
  const hh = tw / 4;
  c.save();
  for (const clip of bridgeClips) c.clip(clip, 'evenodd');
  if (cover <= 0.6) {
    c.strokeStyle = withAlpha(WHITE, 0.45);
    c.lineWidth = Math.max(0.6, tw * 0.025);
    c.lineCap = 'round';
    c.beginPath();
    for (const t of water) {
      const [x, y] = iso(t.i, t.j);
      for (let k = 0; k < 2; k++) {
        const ph = (time * 0.35 + tileHash(t.i, t.j, 60 + k)) % 1;
        const px = x + (ph - 0.5) * hw * 0.9 * (k ? 1 : -1) * 0.5;
        const py = y + (ph - 0.5) * hh * 1.2;
        c.moveTo(px - hw * 0.12, py + hh * 0.04);
        c.lineTo(px + hw * 0.12, py - hh * 0.04);
      }
    }
    c.stroke();
  } else {
    c.strokeStyle = withAlpha(WHITE, 0.7);
    c.lineWidth = Math.max(0.5, tw * 0.015);
    c.beginPath();
    for (const t of water) {
      const [x, y] = iso(t.i, t.j);
      c.moveTo(x - hw * 0.3, y);
      c.lineTo(x, y - hh * 0.2);
      c.lineTo(x + hw * 0.2, y + hh * 0.1);
    }
    c.stroke();
  }
  c.restore();
}
