'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const express = require('express');

const rootDir = path.resolve(__dirname, '..');

function getMetaContent(html, attrName, attrValue) {
  const escaped = attrValue.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const regex = new RegExp(
    `<meta\\s+[^>]*${attrName}=["']${escaped}["'][^>]*content=["']([^"']*)["'][^>]*>`,
    'i'
  );
  const reverseRegex = new RegExp(
    `<meta\\s+[^>]*content=["']([^"']*)["'][^>]*${attrName}=["']${escaped}["'][^>]*>`,
    'i'
  );
  const match = html.match(regex) || html.match(reverseRegex);
  return match ? match[1] : null;
}

function getMetaTagCount(html, attrName, attrValue) {
  const escaped = attrValue.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const tags = html.match(/<meta\b[^>]*>/gi) || [];
  return tags.filter((tag) => new RegExp(`\\b${attrName}\\s*=\\s*["']${escaped}["']`, 'i').test(tag)).length;
}

test('WhatsApp Link Preview - Open Graph & Twitter Metadata Verification', async (t) => {
  const expectedTitle = 'Sattwik Kitchen';
  const expectedDescription = 'Authentic homemade vegetarian South Indian food, tiffins, sweets, snacks, pickles and more. Freshly prepared with care.';
  const expectedImage = 'https://www.sattwikkitchen.ca/images/og-preview.png';
  const expectedUrl = 'https://www.sattwikkitchen.ca/';
  const expectedImageWidth = 1200;
  const expectedImageHeight = 630;

  await t.test('1. public/index.html and index.html contain all required Open Graph and Twitter Card tags', () => {
    for (const relPath of ['public/index.html', 'index.html']) {
      const html = fs.readFileSync(path.join(rootDir, relPath), 'utf8');

      assert.equal(getMetaContent(html, 'property', 'og:title'), expectedTitle, `${relPath}: og:title mismatch`);
      assert.equal(getMetaContent(html, 'property', 'og:description'), expectedDescription, `${relPath}: og:description mismatch`);
      assert.equal(getMetaContent(html, 'property', 'og:image'), expectedImage, `${relPath}: og:image mismatch`);
      assert.equal(getMetaContent(html, 'property', 'og:image:secure_url'), expectedImage, `${relPath}: og:image:secure_url mismatch`);
      assert.equal(getMetaContent(html, 'property', 'og:image:type'), 'image/png', `${relPath}: og:image:type mismatch`);
      assert.equal(getMetaContent(html, 'property', 'og:image:width'), String(expectedImageWidth), `${relPath}: og:image:width mismatch`);
      assert.equal(getMetaContent(html, 'property', 'og:image:height'), String(expectedImageHeight), `${relPath}: og:image:height mismatch`);
      assert.equal(getMetaContent(html, 'property', 'og:image:alt'), 'Sattwik Kitchen — Authentic Homemade Vegetarian South Indian Food', `${relPath}: og:image:alt mismatch`);
      assert.equal(getMetaContent(html, 'property', 'og:url'), expectedUrl, `${relPath}: og:url mismatch`);
      assert.equal(getMetaContent(html, 'property', 'og:type'), 'website', `${relPath}: og:type mismatch`);
      assert.equal(getMetaContent(html, 'property', 'og:site_name'), expectedTitle, `${relPath}: og:site_name mismatch`);

      assert.equal(getMetaContent(html, 'name', 'twitter:card'), 'summary_large_image', `${relPath}: twitter:card mismatch`);
      assert.equal(getMetaContent(html, 'name', 'twitter:title'), expectedTitle, `${relPath}: twitter:title mismatch`);
      assert.equal(getMetaContent(html, 'name', 'twitter:description'), expectedDescription, `${relPath}: twitter:description mismatch`);
      assert.equal(getMetaContent(html, 'name', 'twitter:image'), expectedImage, `${relPath}: twitter:image mismatch`);

      for (const [attribute, name] of [
        ['property', 'og:title'],
        ['property', 'og:description'],
        ['property', 'og:image'],
        ['property', 'og:image:secure_url'],
        ['property', 'og:image:type'],
        ['property', 'og:image:width'],
        ['property', 'og:image:height'],
        ['property', 'og:image:alt'],
        ['property', 'og:url'],
        ['property', 'og:type'],
        ['property', 'og:site_name'],
        ['name', 'twitter:card'],
        ['name', 'twitter:title'],
        ['name', 'twitter:description'],
        ['name', 'twitter:image'],
      ]) {
        assert.equal(getMetaTagCount(html, attribute, name), 1, `${relPath}: expected exactly one ${name} tag`);
      }
    }
  });

  await t.test('2. Static image file exists at public/images/og-preview.png and is served with HTTP 200', async () => {
    const imagePath = path.join(rootDir, 'public', 'images', 'og-preview.png');
    assert.ok(fs.existsSync(imagePath), 'public/images/og-preview.png must exist');
    const stat = fs.statSync(imagePath);
    assert.ok(stat.size > 0, 'public/images/og-preview.png must be non-empty');
    const imageData = fs.readFileSync(imagePath);
    assert.equal(imageData.readUInt32BE(16), expectedImageWidth, 'preview image width mismatch');
    assert.equal(imageData.readUInt32BE(20), expectedImageHeight, 'preview image height mismatch');

    const app = express();
    app.use(express.static(path.join(rootDir, 'public')));

    const server = await new Promise((resolve) => {
      const s = http.createServer(app);
      s.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const { port } = server.address();
      const baseUrl = `http://127.0.0.1:${port}`;

      const htmlRes = await fetch(`${baseUrl}/`);
      assert.equal(htmlRes.status, 200);
      assert.match(htmlRes.headers.get('content-type') || '', /text\/html/i);
      const htmlBody = await htmlRes.text();
      assert.equal(getMetaContent(htmlBody, 'property', 'og:image'), expectedImage);
      assert.equal(getMetaContent(htmlBody, 'property', 'og:image:width'), String(expectedImageWidth));
      assert.equal(getMetaContent(htmlBody, 'property', 'og:image:height'), String(expectedImageHeight));

      const imgRes = await fetch(`${baseUrl}/images/og-preview.png`);
      assert.equal(imgRes.status, 200);
      assert.match(imgRes.headers.get('content-type') || '', /image\/png/i);
    } finally {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
