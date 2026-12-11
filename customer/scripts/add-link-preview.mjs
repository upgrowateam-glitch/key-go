// Adds the link preview (KeyGo picture, title, description) to the booking form page after `expo export`.
// WhatsApp and other apps read these tags from the page HTML; Expo does not write them for this page itself.
// Usage: node scripts/add-link-preview.mjs <export folder>
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.argv[2] || 'dist';
const SITE = 'https://keygo.upgrowa.cloud';
const title = 'Book your KeyGo car';
const text = 'Answer a few quick questions, choose a car that is free on your dates and add your documents. KeyGo confirms on WhatsApp.';
const tags = [
  `<meta name="description" content="${text}"/>`,
  '<meta property="og:type" content="website"/>',
  '<meta property="og:site_name" content="KeyGo"/>',
  `<meta property="og:title" content="${title}"/>`,
  `<meta property="og:description" content="${text}"/>`,
  `<meta property="og:image" content="${SITE}/og-booking.jpg"/>`,
  '<meta property="og:image:type" content="image/jpeg"/>',
  '<meta property="og:image:width" content="1200"/>',
  '<meta property="og:image:height" content="630"/>',
  '<meta property="og:image:alt" content="KeyGo: book your car in a few taps"/>',
  '<meta name="twitter:card" content="summary_large_image"/>',
  '<meta name="theme-color" content="#0C3B2E"/>',
].join('');

const file = join(dir, 'request', '[token].html');
let html = readFileSync(file, 'utf8');
if (!html.includes('og:image')) {
  html = html.replace(/<title[^>]*>[^<]*<\/title>/, `<title>${title} · KeyGo</title>`).replace('</head>', `${tags}</head>`);
  writeFileSync(file, html);
}
console.log(`Link preview added to ${file}`);
