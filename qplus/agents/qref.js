// How a Quora community is referred to, in one place.
//
// Reddit has exactly one kind of community and one way to write it: r/name.
// Quora has TWO, they are not interchangeable, and a strategy that blurs them is
// not executable:
//
//   • a TOPIC  (quora.com/topic/Electric-Vehicles) is a taxonomy node. You do
//     not post to it; questions are tagged into it and you answer those.
//   • a SPACE  (electricvehicles.quora.com) is a community a brand can own,
//     publish to, and grow followers in — the nearest thing to a subreddit.
//
// Every agent prompt, every table and every progress line renders a community
// through here, so the distinction survives all the way to the deliverable.

const asRef = c => {
  if (!c) return { name: '', kind: 'topic', followers: null, url: '', title: '' };
  if (typeof c === 'string') return { name: c, kind: 'topic', followers: null, url: '', title: '' };
  return {
    name: c.name || c.slug || '',
    kind: c.kind === 'space' ? 'space' : 'topic',
    followers: c.followers ?? null,
    url: c.url || '',
    title: c.title || ''
  };
};

const slugify = n => String(n || '').trim().replace(/\s+/g, '-');

const urlFor = c => {
  const r = asRef(c);
  if (r.url) return r.url;
  if (!r.name) return '';
  return r.kind === 'space'
    ? `https://${String(r.name).toLowerCase().replace(/[^a-z0-9-]/g, '')}.quora.com/`
    : `https://www.quora.com/topic/${encodeURIComponent(slugify(r.name))}`;
};

// Short inline label, e.g. `Topic "Electric Vehicles"` / `Space electricvehicles.quora.com`
const label = c => {
  const r = asRef(c);
  if (!r.name) return '';
  return r.kind === 'space' ? `Space ${r.name}` : `Topic "${r.name}"`;
};

// Label plus follower count, for tables and context blocks. A follower count
// that Quora never reported must read as unknown, never as zero.
const labelWithSize = c => {
  const r = asRef(c);
  const base = label(r);
  if (r.followers == null) return base;
  return `${base} — ${Number(r.followers).toLocaleString()} followers`;
};

module.exports = { asRef, urlFor, label, labelWithSize, slugify };
