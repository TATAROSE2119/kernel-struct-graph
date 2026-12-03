import { chromium } from '@playwright/test';
import { readFile, writeFile, copyFile } from 'node:fs/promises';

const browser = await chromium.launch(process.env.KSG_BROWSER_PATH ? { executablePath: process.env.KSG_BROWSER_PATH } : undefined);
try {
  const page = await browser.newPage();
  const svg = await readFile('media/icon.svg', 'utf8');
  const png = await page.evaluate(async (svg) => {
    const image = new Image();
    image.src = `data:image/svg+xml,${encodeURIComponent(svg)}`;
    await image.decode();
    const canvas = document.createElement('canvas'); canvas.width = 128; canvas.height = 128;
    canvas.getContext('2d').drawImage(image, 0, 0);
    return canvas.toDataURL('image/png').split(',')[1];
  }, svg);
  await writeFile('media/icon.png', Buffer.from(png, 'base64'));
  await copyFile('artifacts/inline-member-preview.png', 'media/struct-map-preview.png');
} finally { await browser.close(); }
