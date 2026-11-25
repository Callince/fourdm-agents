// Runs Shopify's own Theme Check on a folder and prints the offences as JSON.
import { check, path } from '@shopify/theme-check-node';
const root = process.argv[2];
const rows = await check(root);
const names = { 0: 'error', 1: 'warning', 2: 'info' };
console.log(JSON.stringify(rows.map(o => ({ check: o.check, level: names[o.severity] ?? String(o.severity), message: o.message, file: String(o.uri).split('/').slice(-2).join('/'), line: (o.start?.line ?? 0) + 1 }))));
