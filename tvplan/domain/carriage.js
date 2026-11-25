'use strict';
// The carriage composite.
//
// There is no public channel-level distribution dataset in India, so carriage is
// a composite proxy rather than a measurement, and it is labelled as one
// everywhere it surfaces. It is assembled from four free signals:
//
//   - DD Free Dish carriage and slot, the strongest single free-reach signal;
//   - TRAI pay/FTA status and MRP, which separates paid-carriage economics from
//     free reach;
//   - bouquet membership, which is how pay channels actually reach subscribers;
//   - permission status, because a cancelled channel has no carriage at all.
//
// The score is ordinal, not a subscriber count. It ranks channels against each
// other for planning shortlists; it does not claim a household number, and the
// query engine refuses to let it be presented as one.

const { db } = require('../db');

// Free Dish slot position is meaningful: the lower-numbered MPEG-2 slots are the
// established, higher-value carriage tier and the auction reserve prices reflect
// that. The bands below are ordinal buckets, not a valuation.
function freedishWeight(lcn) {
  if (lcn == null) return 0;
  if (lcn <= 50) return 40;
  if (lcn <= 100) return 32;
  if (lcn <= 150) return 24;
  return 18;
}

function scoreOne(row) {
  const parts = [];
  let score = 0;

  if (row.status === 'cancelled') {
    return { score: 0, band: 'none', parts: [{ signal: 'permission', value: 'cancelled', points: 0 }],
      basis: 'Permission cancelled — no carriage is asserted.' };
  }

  const fd = freedishWeight(row.freedish_lcn);
  if (fd) { score += fd; parts.push({ signal: 'free_dish_slot', value: 'LCN ' + row.freedish_lcn, points: fd }); }

  if (row.pay_fta === 'pay') {
    score += 20; parts.push({ signal: 'pay_carriage', value: 'reported to TRAI as pay', points: 20 });
    if (row.bouquets > 0) {
      const b = Math.min(25, 5 * row.bouquets);
      score += b; parts.push({ signal: 'bouquet_membership', value: row.bouquets + ' bouquet(s)', points: b });
    }
    if (row.mrp != null) {
      // A low MRP reaches more subscribers than a high one, all else equal.
      const m = row.mrp <= 5 ? 10 : row.mrp <= 12 ? 6 : 3;
      score += m; parts.push({ signal: 'mrp', value: '₹' + row.mrp, points: m });
    }
  } else if (row.pay_fta === 'fta') {
    score += 15; parts.push({ signal: 'fta', value: 'free to air', points: 15 });
  }

  if (row.is_doordarshan) { score += 20; parts.push({ signal: 'doordarshan', value: 'public service carriage', points: 20 }); }

  const band = score >= 60 ? 'high' : score >= 35 ? 'medium' : score > 0 ? 'low' : 'unknown';
  return {
    score, band, parts,
    basis: 'Composite proxy from Free Dish slot, TRAI pay/FTA status, bouquet membership and MRP. ' +
      'Ordinal only — this is not a subscriber or household figure, and no public channel-level distribution dataset exists in India.',
  };
}

const SQL = `
  SELECT c.id, c.canonical_name, c.status, c.pay_fta, c.mrp, c.trai_genre,
         (SELECT lcn FROM carriage cr WHERE cr.channel_id=c.id AND cr.platform='freedish'
           ORDER BY cr.fiscal_year DESC LIMIT 1) AS freedish_lcn,
         (SELECT fiscal_year FROM carriage cr WHERE cr.channel_id=c.id AND cr.platform='freedish'
           ORDER BY cr.fiscal_year DESC LIMIT 1) AS freedish_fy,
         (SELECT COUNT(*) FROM bouquet_channels bc JOIN bouquets bq ON bq.id=bc.bouquet_id
           WHERE bc.channel_id=c.id AND bq.as_on=(SELECT MAX(as_on) FROM bouquets)) AS bouquets,
         EXISTS(SELECT 1 FROM carriage cr WHERE cr.channel_id=c.id AND cr.platform='doordarshan') AS is_doordarshan
  FROM channels c`;

function forChannel(id) {
  const row = db.prepare(SQL + ' WHERE c.id=?').get(id);
  if (!row) return null;
  return { channel_id: id, name: row.canonical_name, fiscal_year: row.freedish_fy || null, ...scoreOne(row) };
}

function all(limit = 2000) {
  return db.prepare(SQL + ' ORDER BY c.canonical_name LIMIT ?').all(limit)
    .map((r) => ({ channel_id: r.id, name: r.canonical_name, genre: r.trai_genre, fiscal_year: r.freedish_fy || null, ...scoreOne(r) }));
}

function distribution() {
  const out = { high: 0, medium: 0, low: 0, unknown: 0, none: 0 };
  for (const r of all(100000)) out[r.band] = (out[r.band] || 0) + 1;
  return out;
}

module.exports = { forChannel, all, distribution, scoreOne, freedishWeight };
