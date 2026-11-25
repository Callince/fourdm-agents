# Project Brain

Drop your brand's authoritative documents in this folder. The server reads them
on every content run and Claude is instructed to **strictly adhere** to them —
positioning, tone of voice, facts, product names and product-page URLs.

Supported files (read automatically, including sub-folders):

- Text: `.txt`, `.md`, `.csv`, `.tsv`, `.json`, `.html`, `.xml`, `.rtf`, `.log`
- Office: `.docx`, `.pptx`, `.xlsx` (text is extracted in-process)
- PDFs and images are ignored (no text extraction) — convert key PDFs to text/Docx.

You can also paste brand knowledge in Settings → it is merged with these files.
Combined Brain content is capped at ~60,000 characters sent to the model.

This README itself is included as Brain content, so replace or delete it once you
add your real documents.
