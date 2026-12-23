"use client";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { cn } from "@/lib/utils";

/** Agent documents (GitHub-flavoured markdown, tables included), themed to the app. */
export function Markdown({ children, className }: { children: string; className?: string }) {
  return (
    <div className={cn("md-doc text-[14.5px] leading-relaxed", className)}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          h1: (p) => <h2 className="mt-6 mb-3 font-display text-xl font-bold first:mt-0" {...p} />,
          h2: (p) => <h3 className="mt-6 mb-2 font-display text-lg font-bold first:mt-0" {...p} />,
          h3: (p) => <h4 className="mt-5 mb-1.5 font-display text-[15px] font-semibold" {...p} />,
          h4: (p) => <h5 className="mt-4 mb-1 text-sm font-semibold" {...p} />,
          p: (p) => <p className="my-2.5" {...p} />,
          ul: (p) => <ul className="my-2.5 list-disc space-y-1 pl-5 marker:text-primary" {...p} />,
          ol: (p) => <ol className="my-2.5 list-decimal space-y-1 pl-5 marker:font-semibold marker:text-primary" {...p} />,
          a: (p) => <a className="font-medium text-primary underline underline-offset-2" target="_blank" rel="noreferrer" {...p} />,
          strong: (p) => <strong className="font-semibold text-foreground" {...p} />,
          blockquote: (p) => <blockquote className="my-3 rounded-r-xl border-l-4 border-primary/50 bg-secondary/50 px-4 py-2 text-secondary-foreground" {...p} />,
          code: (p) => <code className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-[12.5px]" {...p} />,
          hr: () => <hr className="my-5" />,
          table: (p) => (
            <div className="my-4 overflow-x-auto rounded-xl border scrollbar-thin">
              <table className="w-full text-[13px]" {...p} />
            </div>
          ),
          thead: (p) => <thead className="bg-muted/70" {...p} />,
          th: (p) => <th className="whitespace-nowrap px-3 py-2 text-left text-[11px] font-bold uppercase tracking-wider text-muted-foreground" {...p} />,
          td: (p) => <td className="border-t px-3 py-2 align-top tabular" {...p} />,
        }}
      >
        {children}
      </ReactMarkdown>
    </div>
  );
}
