// Creates this site's pages and menus in a Shopify store. It shows its plan first and changes nothing without --apply.
// It never touches existing pages, menus, products or themes, and it never publishes a theme.
//
//   SHOPIFY_STORE=your-store.myshopify.com SHOPIFY_TOKEN=... node setup.mjs            (shows the plan)
//   SHOPIFY_STORE=your-store.myshopify.com SHOPIFY_TOKEN=... node setup.mjs --apply    (does it; pages stay hidden)
//   add --publish to make the new pages visible
//
// The token is an Admin API access token with: read_content, write_content, read_online_store_navigation,
// write_online_store_navigation, read_products, write_products. It is read from the environment and stored nowhere.
import { readFile } from 'node:fs/promises';

const VERSION = '2026-10';
const store = process.env.SHOPIFY_STORE, token = process.env.SHOPIFY_TOKEN;
const apply = process.argv.includes('--apply'), publish = process.argv.includes('--publish');
if (!/^[a-z0-9-]+\.myshopify\.com$/.test(store ?? '') || !token) {
  console.error('Set SHOPIFY_STORE (your-store.myshopify.com) and SHOPIFY_TOKEN first.');
  process.exit(1);
}
const plan = JSON.parse(await readFile(new URL('./plan.json', import.meta.url), 'utf8'));

async function ask(query, variables = {}) {
  const r = await fetch(`https://${store}/admin/api/${VERSION}/graphql.json`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': token }, body: JSON.stringify({ query, variables }) });
  if (!r.ok) throw new Error(`Shopify answered ${r.status}`);
  const { data, errors } = await r.json();
  if (errors) throw new Error(errors.map(e => e.message).join('; '));
  return data;
}

const PAGES = `query Pages($after: String) { pages(first: 100, after: $after) { nodes { id handle } pageInfo { hasNextPage endCursor } } }`;
const MENUS = `query Menus { menus(first: 100) { nodes { id handle } } }`;
const PAGE = `mutation Page($page: PageCreateInput!) { pageCreate(page: $page) { page { id handle } userErrors { field message } } }`;
const MENU = `mutation Menu($title: String!, $handle: String!, $items: [MenuItemCreateInput!]!) { menuCreate(title: $title, handle: $handle, items: $items) { menu { id } userErrors { field message } } }`;
const FIELD = `mutation Field($definition: MetafieldDefinitionInput!) { metafieldDefinitionCreate(definition: $definition) { createdDefinition { id } userErrors { field message code } } }`;

const have = new Map();
for (let after = null; ;) {
  const { pages } = await ask(PAGES, { after });
  pages.nodes.forEach(p => have.set(p.handle, p.id));
  if (!pages.pageInfo.hasNextPage) break;
  after = pages.pageInfo.endCursor;
}
const menus = new Set((await ask(MENUS)).menus.nodes.map(m => m.handle));
const fails = [];
const check = (what, errors) => { if (errors.length) fails.push(`${what}: ${errors.map(e => e.message).join('; ')}`); else console.log(`done  ${what}`); };

for (const p of plan.pages) {
  const what = `page ${p.handle}`;
  if (have.has(p.handle)) { console.log(`kept  ${what} (it already exists)`); continue; }
  if (!apply) { console.log(`would create ${what} with template ${p.templateSuffix}`); continue; }
  const { pageCreate } = await ask(PAGE, { page: { title: p.title, handle: p.handle, templateSuffix: p.templateSuffix, isPublished: publish, body: '', metafields: [
    { namespace: 'global', key: 'title_tag', type: 'single_line_text_field', value: p.seoTitle },
    { namespace: 'global', key: 'description_tag', type: 'multi_line_text_field', value: p.seoText }] } });
  if (pageCreate.page) have.set(p.handle, pageCreate.page.id);
  check(what, pageCreate.userErrors);
}
for (const m of plan.menus) {
  const what = `menu ${m.handle}`;
  if (menus.has(m.handle)) { console.log(`kept  ${what} (it already exists)`); continue; }
  const items = m.items.map(i => i.page ? { title: i.title, type: 'PAGE', resourceId: have.get(i.page) } : { title: i.title, type: i.type }).filter(i => i.type !== 'PAGE' || i.resourceId);
  if (!apply) { console.log(`would create ${what} with ${m.items.length} links`); continue; }
  const { menuCreate } = await ask(MENU, { title: m.title, handle: m.handle, items });
  check(what, menuCreate.userErrors);
}
for (const f of plan.fields) {
  const what = `product field ${f.key}`;
  if (!apply) { console.log(`would create ${what}`); continue; }
  const { metafieldDefinitionCreate } = await ask(FIELD, { definition: { name: f.name, namespace: 'custom', key: f.key, type: f.type, ownerType: 'PRODUCT', pin: true } });
  const errors = metafieldDefinitionCreate.userErrors;
  if (errors.some(e => e.code === 'TAKEN')) console.log(`kept  ${what} (it already exists)`); else check(what, errors);
}
if (fails.length) { console.error(`\n${fails.length} could not be done:\n${fails.join('\n')}`); process.exit(1); }
console.log(apply ? '\nFinished.' : '\nNothing was changed. Add --apply to do it.');
