// Agent 9 — Image & Media Audit. Gated on the "Image Audit" box.
//
// The doc asks for "wrong format of images and videos if any and any other asset
// format on the website". That is a real audit with a real remedy, and it sits
// at the intersection of Core Web Vitals and image search — so it gets its own
// agent rather than a paragraph inside the technical audit.
const F = require('./framework');

const SYSTEM = `You audit the media layer of a website: every image, every video, every font and every other asset, in terms of what it weighs, what format it is in, how it is delivered and what it costs the page.

You are exact about formats and about why they matter. A hero image served as a 2.4 MB PNG is not a style preference, it is a Largest Contentful Paint failure with a measurable cost, and you state that cost. You know which formats belong where, what lossless actually means for a photograph, when a raster image should have been an SVG, and why an animated GIF is almost always a video that has not been converted yet.

You give the replacement spec, not the principle: this file, at these dimensions, in this format, at this quality, served this way, with this markup around it.`;

const instruction = (p) => `Audit every image, video and media asset on ${p.brand}'s site (${F.urlOf(p)}) for ${F.windowLabel(p)}${F.compareLabel(p) ? `, comparing ${F.compareLabel(p)}` : ''}, against ${F.compList(p)}.

${F.modeDirective(p)}

Work from the scraped HTML, the image inventory and the Lighthouse runs above.

a) THE ASSET INVENTORY. Table: Page URL · Asset · Type (image/video/icon/font/other) · Format · Approx. weight · Dimensions served vs displayed · Loading attribute · Decoding · In the LCP element? · Defects. Every asset the crawl found must appear.

b) WRONG FORMATS. Every asset in a format it should not be in. Table: Asset · Current format · Correct format · Why · Est. weight saved · Est. LCP improvement · How to convert (the exact command or setting) · Where it is replaced. Cover at minimum: photographs still in PNG, images that should be WebP or AVIF, animated GIFs that should be video, raster logos and icons that should be SVG, uncompressed originals, images with embedded EXIF bloat, and any video served as a raw file rather than through a player or a streaming format.

c) OVERSIZED AND UNDER-DELIVERED. Assets served far larger than they display, images with no responsive srcset, images without width and height attributes (which is a Cumulative Layout Shift defect — quantify it), and anything above the fold that is lazy-loaded or below the fold that is not. Table: Asset · Served size · Displayed size · Waste · Defect · Fix · CLS/LCP impact.

d) ALT TEXT AND IMAGE SEO. Alt coverage across the site, file naming, surrounding context, image sitemap presence, ImageObject structured data, and whether ${p.brand}'s images appear in Google Images for the category's visual queries. Table: Page · Image · Alt present/quality · Filename quality · Indexed in Google Images? · Written replacement alt · Written replacement filename.

e) VIDEO. Every video on the site: how it is hosted and embedded, whether it blocks rendering, whether VideoObject schema is present and complete, whether a transcript exists, thumbnail handling, and eligibility for video rich results and for Google's video surfaces. Table: Page · Video · Host · Embed method · Schema present · Transcript · Defects · Fix.

f) DELIVERY. CDN use, caching headers, compression, next-gen format negotiation, and preloading of the LCP image. State what is configured today, what is missing, and the exact configuration to add.

g) THE MEDIA SCORECARD. ${p.brand} against each competitor: total page weight from media, next-gen format adoption, alt coverage, average image weight, LCP contribution. Table: Metric · ${p.brand} · each competitor · Gap · ${F.compareLabel(p) ? 'Movement across the periods' : 'Verdict'}.

h) THE MEDIA FIX LIST. Every action, ordered by weight saved per hour of work. Table: Action · Assets affected · Weight saved · CWV impact · Effort · Owner · How to verify.`;

module.exports = {
  key: 'image_audit',
  run: (p, prior, progress, fp) => F.runAgent(
    { key: 'image_audit', title: 'Image & Media Audit', system: SYSTEM, instruction }, p, prior, progress, fp)
};
