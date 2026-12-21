// ロゴの SVG からアプリのアイコン（1024px の PNG）を作る。作った build/icon.png はリポジトリに入れてある。
// 作り直すとき（@resvg/resvg-js は依存に入れていないので、作業用のフォルダに入れて使う）:
//   npm install @resvg/resvg-js@2.6.2
//   node make-icon.mjs ../../../packages/ui/src/assets/logo.svg ../build/icon.png
// 開発版（Iolite Dev）のアイコンは、ロゴの色を変えて作る:
//   node make-icon.mjs ../../../packages/ui/src/assets/logo.svg ../build/icon-dev.png '#e0a84a'
import { readFileSync, writeFileSync } from 'node:fs';
import { Resvg } from '@resvg/resvg-js';

const [logoFile, out, color = '#8c86f0'] = process.argv.slice(2);
const logo = readFileSync(logoFile, 'utf8');
const inner = logo.replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '');

// Mac の流儀に合わせて、周りに余白を取った角丸の正方形にする（Windows でもそのまま使う）
const size = 1024;
const pad = 100;
const box = size - pad * 2;
const logoW = 540;
const scale = logoW / 290;
const logoH = 251.15 * scale;
const x = (size - logoW) / 2;
// 三角形は重心が下にあるので、少しだけ上に寄せる
const y = (size - logoH) / 2 - 12;

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#26263a"/>
      <stop offset="1" stop-color="#15151b"/>
    </linearGradient>
  </defs>
  <rect x="${pad}" y="${pad}" width="${box}" height="${box}" rx="185" fill="url(#bg)"/>
  <rect x="${pad + 1.5}" y="${pad + 1.5}" width="${box - 3}" height="${box - 3}" rx="184" fill="none" stroke="#3e3e4e" stroke-width="3"/>
  <g transform="translate(${x} ${y}) scale(${scale})" fill="${color}">${inner}</g>
</svg>`;

const png = new Resvg(svg, { fitTo: { mode: 'width', value: size } }).render().asPng();
writeFileSync(out, png);
console.log(`wrote ${out} (${png.length} bytes)`);
