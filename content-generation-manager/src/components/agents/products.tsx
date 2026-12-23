"use client";
import { Link2, Package, ShoppingBag } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Ext, Gaps, Grid, Kpi, Section, arr, host, int, num, rec, str, type AgentViewProps, type Rec } from "./bits";

const price = (p: Rec) => (num(p.price) != null ? `${str(p.currency)} ${int(p.price)}`.trim() : "");

/** Products connect: the catalogue found on the site and the product matched to each output. */
export default function ProductsView({ output }: AgentViewProps) {
  const o = rec(output);
  const catalog = rec(o.catalog), products = arr(catalog.products), picks = arr(o.picks);
  const count = num(catalog.count) ?? products.length;
  const linked = picks.filter((p) => str(p.url)).length;
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
        <Kpi icon={Package} label="Products found" value={int(count)} sub={str(catalog.method) || "on the brand's site"} color="var(--c6)" />
        <Kpi icon={Link2} label="Outputs with a product" value={picks.length ? `${linked} of ${picks.length}` : "—"} sub="one click from the content" color="var(--c5)" />
        <Kpi icon={ShoppingBag} label="Left without one" value={picks.length ? int(picks.length - linked) : "—"} sub="no product was honestly relevant" color="var(--c4)" />
      </div>

      <Section title="Product per output" icon={Link2} color="var(--c5)" description="A forced product is worse than none, so an output may carry no product link.">
        <Grid head={["#", "Product linked", "Why", "Where the link sits"]} right={[0]} wide={[2, 3]} empty="No product link is planned."
          rows={picks.map((p) => [
            int(p.idx),
            str(p.product) ? <div key="p"><Ext href={p.url}>{str(p.product)}</Ext>{price(p) && <p className="text-xs text-muted-foreground tabular">{price(p)}</p>}</div> : <Badge key="p" variant="muted">none</Badge>,
            <span key="w" className="text-xs text-muted-foreground">{str(p.why)}</span>,
            <div key="x">{str(p.where) || "—"}{str(p.how) && <p className="mt-1 text-xs text-muted-foreground">{str(p.how)}</p>}</div>,
          ])} />
        {str(o.note) && <p className="mt-3 text-sm leading-relaxed text-muted-foreground">{str(o.note)}</p>}
      </Section>

      {products.length > 0 && (
        <Section title="Catalogue sample" icon={Package} color="var(--c6)" description={`${products.length} of ${int(count)} products shown.`}>
          <Grid head={["Product", "Category", "Price"]} right={[2]} cap={8}
            rows={products.map((p) => [<Ext key="n" href={p.url}>{str(p.name) || host(p.url)}</Ext>, str(p.category), price(p) || "not shown"])} />
        </Section>
      )}
      <Gaps gaps={o.gaps} />
    </div>
  );
}
