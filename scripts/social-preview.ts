// Makes docs/media/social-preview.png, the 1280x640 picture GitHub shows when the repository is linked somewhere
// (Hacker News, X, Reddit, Slack, Discord). Without it those links show a plain text card.
//
//   npx tsx scripts/demo-media.ts     # first, so docs/media/editor.png exists
//   npx tsx scripts/social-preview.ts
//
// It draws with the same @napi-rs/canvas and the same bundled fonts as the graphics renderer, so nothing is fetched
// and the picture can be rebuilt by anyone who clones the repository. The only picture it embeds is the editor
// screenshot, which scripts/demo-media.ts makes from the example project.
//
// GitHub does not let this be uploaded through its API: put the file in
// Settings -> General -> Social preview -> Upload an image.
import fs from 'node:fs';
import path from 'node:path';
import {createCanvas, loadImage} from '@napi-rs/canvas';
import {ROOT} from '../server/config.mjs';
import {registerFonts} from '../server/overlay/fonts';

const W = 1280;
const H = 640;
const BG = '#0b0e14';
const FG = '#edf2f8';
const DIM = '#8e9bad';
const ACCENT = '#a3e635';
const BLUE = '#60a5fa';
const EDGE = '#262e3c';

const MEDIA = path.join(ROOT, 'docs', 'media');
const SHOT = path.join(MEDIA, 'editor.png');
const OUT = path.join(MEDIA, 'social-preview.png');

async function main() {
  if (!fs.existsSync(SHOT)) {
    throw new Error(`${path.relative(ROOT, SHOT)} is missing - run "npx tsx scripts/demo-media.ts" first`);
  }
  registerFonts();

  const canvas = createCanvas(W, H);
  const c = canvas.getContext('2d');
  c.fillStyle = BG;
  c.fillRect(0, 0, W, H);

  // The editor, bleeding off the right edge so it reads as a window the card is cropping, not a pasted rectangle.
  const shot = await loadImage(SHOT);
  const sw = 820;
  const sh = Math.round((sw * shot.height) / shot.width);
  const x = W - sw + 120;
  const y = 56;
  c.fillStyle = EDGE;
  c.fillRect(x - 2, y - 2, sw + 4, Math.min(sh, H - y - 40) + 4);
  c.save();
  c.beginPath();
  c.rect(x, y, sw, Math.min(sh, H - y - 40));
  c.clip();
  c.drawImage(shot, x, y, sw, sh);
  c.restore();

  // Fade its left edge into the background, so the words are not fighting the screenshot for attention.
  const fade = c.createLinearGradient(x, 0, x + 220, 0);
  fade.addColorStop(0, BG);
  fade.addColorStop(1, 'rgba(11,14,20,0)');
  c.fillStyle = fade;
  c.fillRect(x, y - 2, 220, Math.min(sh, H - y - 40) + 4);

  // The words. Short lines: this is read at about a third of this size in a link preview.
  const L = 72;
  c.textBaseline = 'top';
  c.fillStyle = ACCENT;
  c.font = '700 21px Inter';
  c.fillText('OPEN SOURCE  ·  MIT', L, 118);
  c.fillStyle = FG;
  c.font = '900 96px Inter';
  c.fillText('Studio', L, 148);
  c.font = '700 36px Inter';
  c.fillText('An AI agent edits real', L, 276);
  c.fillText('video. You watch the', L, 320);
  c.fillStyle = BLUE;
  c.fillText('timeline.', L, 364);
  c.fillStyle = DIM;
  c.font = '400 23px Inter';
  c.fillText('33 MCP tools · ffmpeg · runs locally', L, 436);
  c.fillText('No paid dependency', L, 470);
  c.fillStyle = EDGE;
  c.fillRect(L, 518, 96, 2);
  c.fillStyle = DIM;
  c.font = '400 20px Inter';
  c.fillText('github.com/sabbirhasan2304-sys/ai-video-editor', L, 540);

  fs.writeFileSync(OUT, canvas.toBuffer('image/png'));
  console.log(`wrote ${path.relative(ROOT, OUT)} (${W}x${H})`);
}

main().catch((e) => {
  console.error(String((e as Error).message ?? e));
  process.exit(1);
});
