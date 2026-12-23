"use client";
import * as React from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/form";
import { Button } from "@/components/ui/button";
import { api, ApiClientError } from "@/lib/api";

export function NewBrandDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const router = useRouter();
  const [f, setF] = React.useState({ name: "", domain: "", industry: "" });
  const [err, setErr] = React.useState<Record<string, string>>({});
  const [busy, setBusy] = React.useState(false);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr({});
    try {
      await api.post("/api/tenants", f);
      toast.success(`${f.name} added — now fill in its content brief`);
      onOpenChange(false);
      setF({ name: "", domain: "", industry: "" });
      router.push("/overview?new=1");
      router.refresh();
    } catch (e) {
      const x = e as ApiClientError;
      setErr(x.fields ?? { _: x.message });
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Add a brand" description="Each brand is isolated: its own connected accounts, credentials, campaigns and data.">
        <form onSubmit={submit} className="flex flex-col gap-4">
          <Field label="Brand name" error={err.name}>
            <Input autoFocus value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. Voltra Motors" required />
          </Field>
          <Field
            label="Website domain (optional)"
            hint="Optional — the brief asks for the brand URL too."
            error={err.domain}
          >
            <Input value={f.domain} onChange={(e) => setF({ ...f, domain: e.target.value })} placeholder="brand.com" inputMode="url" />
          </Field>
          <Field label="Industry" error={err.industry}>
            <Input value={f.industry} onChange={(e) => setF({ ...f, industry: e.target.value })} placeholder="Automotive, BFSI, Real estate…" />
          </Field>
          {err._ && <p className="text-sm text-destructive">{err._}</p>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" variant="brand" loading={busy}>Create brand</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
