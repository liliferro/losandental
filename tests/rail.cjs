const assert = require('node:assert/strict');
const { resolve } = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');

(async () => {
  const browser = await chromium.launch();
  try {
    for (const [width, height] of [[1280, 860], [1440, 768], [1820, 800], [1280, 650], [1440, 1080]]) {
      const page = await browser.newPage({ viewport: { width, height }, reducedMotion: 'reduce' });
      await page.goto(pathToFileURL(resolve('dist/_preview.html')).href);
      const caption = page.locator('.doccap');
      const photo = page.locator('.docimg');
      assert.ok(await caption.isVisible(), `Doctor name hidden at ${width}x${height}`);
      assert.ok(await photo.isVisible(), `Doctor photo hidden at ${width}x${height}`);
      assert.match(await caption.innerText(), /Dr\. José Luis Morales/);
      const nameBox = await caption.boundingBox();
      const photoBox = await photo.boundingBox();
      assert.ok(Math.abs(photoBox.x) < 1, `Photo is not flush with the left edge at ${width}x${height}`);
      assert.ok(nameBox.x >= photoBox.x + photoBox.width, `Doctor name overlaps photo at ${width}x${height}`);
      assert.ok(nameBox.y >= 0 && nameBox.y + nameBox.height <= height, `Doctor name outside viewport at ${width}x${height}`);
      const lastPhone = await page.locator('.phones a').last().boundingBox();
      assert.ok(lastPhone.y + lastPhone.height <= nameBox.y, `Phone overlaps doctor name at ${width}x${height}`);
      assert.ok(await photo.evaluate(img => img.complete && img.naturalWidth > 0));
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      if (width === 1440 && height === 768) await page.screenshot({ path: 'tests/rail-desktop.png' });
      await page.close();
      console.log(`Doctor visible, contacts readable: ${width}x${height}`);
    }
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
