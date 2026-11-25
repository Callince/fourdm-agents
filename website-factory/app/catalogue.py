"""Product lists: read from a Shopify, WooCommerce or plain file, or from what the brand publishes, and written as Shopify's import file. Nothing is made up."""
from __future__ import annotations

import csv
import html
import io
import re
from pathlib import Path

ALIASES = {
    "handle": ("handle", "url handle", "slug"), "title": ("title", "name", "product", "product name", "product title", "item"), "body": ("body (html)", "body html", "description", "product description", "short description", "details"),
    "vendor": ("vendor", "brand", "brands", "brand name"), "type": ("type", "product type", "category", "categories", "product category"), "tags": ("tags", "tag"), "sku": ("variant sku", "sku", "item code", "code"),
    "price": ("variant price", "price", "regular price", "selling price", "sale price", "rate", "mrp"), "was": ("variant compare at price", "compare-at price", "compare at price", "mrp price", "list price"),
    "o1n": ("option1 name", "attribute 1 name"), "o1v": ("option1 value", "attribute 1 value(s)", "size", "pack size", "weight/size", "variant"), "o2n": ("option2 name",), "o2v": ("option2 value",),
    "grams": ("variant grams", "weight value (grams)", "grams"), "barcode": ("variant barcode", "barcode", "ean", "gtin"), "image": ("image src", "product image url", "image", "images", "image url", "picture"), "alt": ("image alt text", "image alt"),
    "quantity": ("variant inventory qty", "inventory quantity", "stock", "quantity"), "net_quantity": ("net quantity", "net weight", "net wt"), "country_of_origin": ("country of origin", "origin"), "manufacturer": ("manufacturer", "manufactured by"), "ingredients": ("ingredients",),
    "fssai_licence": ("fssai", "fssai licence", "fssai license"), "best_before": ("best before", "shelf life"),
}
LAW = {"net_quantity": "Net quantity", "country_of_origin": "Country of origin", "manufacturer": "Manufactured by", "packer_importer": "Packed or imported by", "ingredients": "Ingredients", "best_before": "Best before", "fssai_licence": "FSSAI licence", "consumer_care": "Consumer care"}
HEAD = ["Handle", "Title", "Body (HTML)", "Vendor", "Type", "Tags", "Published", "Option1 Name", "Option1 Value", "Option2 Name", "Option2 Value", "Variant SKU", "Variant Grams", "Variant Inventory Tracker", "Variant Inventory Policy", "Variant Fulfillment Service",
        "Variant Price", "Variant Compare At Price", "Variant Requires Shipping", "Variant Taxable", "Variant Barcode", "Image Src", "Image Position", "Image Alt Text", "Gift Card", "Status"]


class BadList(ValueError):
    pass


def money(value) -> str:
    """A price exactly as written, without its sign. Anything unclear is left empty."""
    text = re.sub(r"[^\d.,]", "", str(value or ""))
    text = re.sub(r",(?=\d{2,3}(\D|$))", "", text)
    return text if re.fullmatch(r"\d+(\.\d{1,2})?", text) else ""


def slug(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")[:80] or "product"


def rows_of(data: bytes, name: str) -> list[list[str]]:
    if name.lower().endswith(".xlsx"):
        from openpyxl import load_workbook
        try:
            sheet = load_workbook(io.BytesIO(data), read_only=True, data_only=True).worksheets[0]
            return [["" if v is None else str(v) for v in row] for row in sheet.iter_rows(max_row=5000, max_col=80, values_only=True)]
        except Exception as err:  # openpyxl raises many kinds
            raise BadList("That spreadsheet could not be read.") from err
    for code in ("utf-8-sig", "utf-16", "cp1252"):
        try:
            text = data.decode(code)
            break
        except UnicodeError:
            continue
    else:
        raise BadList("That file is not readable as text.")
    try:
        dialect = csv.Sniffer().sniff(text[:4000], delimiters=",;\t|")
    except csv.Error:
        dialect = csv.excel
    return list(csv.reader(io.StringIO(text), dialect))[:5000]


def read(data: bytes, name: str) -> list[dict]:
    """Products with their variants and pictures."""
    rows = [r for r in rows_of(data, name) if any(c.strip() for c in r)]
    if len(rows) < 2:
        raise BadList("The file has no products in it.")
    top = [re.sub(r"\s+", " ", c.strip().lower().replace("_", " ")) for c in rows[0]]
    where = {key: next((top.index(a) for a in names if a in top), None) for key, names in ALIASES.items()}
    if where["title"] is None:
        raise BadList("I could not find a column with the product name. Call it Title or Name.")
    if where["price"] is not None and top[where["price"]] != "mrp" and where["was"] is None and "mrp" in top:
        where["was"] = top.index("mrp")
    out: dict[str, dict] = {}
    last = ""
    for r in rows[1:]:
        cell = lambda k: r[where[k]].strip() if where[k] is not None and where[k] < len(r) else ""
        title = cell("title")
        handle = slug(cell("handle")) if cell("handle") else slug(title) if title else last
        if not handle or (not title and handle not in out):
            continue
        last = handle
        p = out.setdefault(handle, {"handle": handle, "title": title[:255], "body": cell("body")[:20_000], "vendor": cell("vendor")[:120], "type": cell("type").split(">")[-1].strip()[:120], "tags": cell("tags")[:500], "o1n": cell("o1n"), "o2n": cell("o2n"), "variants": [], "images": [], "law": {k: cell(k)[:300] for k in LAW if k in where and cell(k)}})
        v = {"o1": cell("o1v")[:200], "o2": cell("o2v")[:200], "sku": cell("sku")[:100], "price": money(cell("price")), "was": money(cell("was")), "grams": re.sub(r"\D", "", cell("grams").split(".")[0]), "barcode": cell("barcode")[:60]}
        if (v["o1"] or v["price"] or v["sku"] or not p["variants"]) and v not in p["variants"]:
            if title or v["o1"] or v["price"]:
                p["variants"].append(v)
        for link in re.split(r"[,|]\s*(?=https?://)", cell("image")):
            if re.match(r"https?://", link.strip()) and link.strip() not in [i[0] for i in p["images"]]:
                p["images"].append((link.strip(), cell("alt")[:200]))
    for p in out.values():
        if len(p["variants"]) > 1 and not p["o1n"]:
            p["o1n"] = "Size"
    return list(out.values())


def from_library(offers: list[dict], pictures: list[dict], vendor: str) -> list[dict]:
    """What the brand's own site says it sells. A price is kept only if the site states it in rupees-and-paise form."""
    out = []
    for o in offers:
        v = o["value"] if isinstance(o["value"], dict) else {}
        if not v.get("name"):
            continue
        pic = next((p["value"].get("url") for p in pictures if p["name"].strip().lower() == v["name"].strip().lower() and p["value"].get("url")), None)
        out.append({"handle": slug(v["name"]), "title": v["name"], "body": v.get("description", ""), "vendor": vendor, "type": "", "tags": "", "o1n": "", "o2n": "", "law": {}, "images": [(pic, v["name"])] if pic else [],
                    "variants": [{"o1": "", "o2": "", "sku": "", "price": money(v.get("price", "")), "was": "", "grams": "", "barcode": ""}]})
    seen: dict[str, dict] = {}
    for p in out:
        seen.setdefault(p["handle"], p)
    return list(seen.values())


def guard(text: str) -> str:
    """A cell that starts like a formula is not a formula."""
    return f"'{text}" if text[:1] in "=@" or re.match(r"^[+-][A-Za-z(]", text) else text


def shopify_csv(products: list[dict]) -> str:
    """Shopify's product import. Everything arrives as a draft, so nothing is sold before a person has checked it."""
    out = io.StringIO()
    w = csv.DictWriter(out, HEAD, lineterminator="\n")
    w.writeheader()
    for p in products:
        body = p["body"] if re.search(r"<\w+", p["body"]) else "".join(f"<p>{html.escape(x.strip())}</p>" for x in p["body"].split("\n") if x.strip())
        body = re.sub(r"(?is)<(script|iframe|object|embed|style)\b.*?</\1>|\son\w+\s*=\s*(\"[^\"]*\"|'[^']*'|\S+)", "", body)
        for n in range(max(len(p["variants"]), len(p["images"]), 1)):
            row = {"Handle": p["handle"]}
            if n == 0:
                row |= {"Title": guard(p["title"]), "Body (HTML)": body, "Vendor": guard(p["vendor"]), "Type": guard(p["type"]), "Tags": guard(p["tags"]), "Published": "FALSE", "Gift Card": "FALSE", "Status": "draft", "Option1 Name": p["o1n"] or "Title", "Option2 Name": p["o2n"]}
            if n < len(p["variants"]):
                v = p["variants"][n]
                row |= {"Option1 Value": v["o1"] or "Default Title", "Option2 Value": v["o2"], "Variant SKU": guard(v["sku"]), "Variant Grams": v["grams"], "Variant Inventory Tracker": "shopify", "Variant Inventory Policy": "deny", "Variant Fulfillment Service": "manual", "Variant Price": v["price"],
                        "Variant Compare At Price": v["was"], "Variant Requires Shipping": "TRUE", "Variant Taxable": "TRUE", "Variant Barcode": guard(v["barcode"])}
            if n < len(p["images"]):
                row |= {"Image Src": p["images"][n][0], "Image Position": n + 1, "Image Alt Text": guard(p["images"][n][1])}
            w.writerow(row)
    return out.getvalue()


def law_csv(products: list[dict]) -> str:
    """Details the law asks for, in a list to copy into the product fields."""
    out = io.StringIO()
    w = csv.writer(out, lineterminator="\n")
    w.writerow(["Handle", "Title", *LAW.values()])
    for p in products:
        w.writerow([p["handle"], guard(p["title"]), *(guard(p["law"].get(k, "")) for k in LAW)])
    return out.getvalue()


def load(files: list[dict]) -> tuple[list[dict], list[str]]:
    found, notes = [], []
    for f in files:
        try:
            found += read(Path(f["path"]).read_bytes(), f["name"])
        except (BadList, OSError) as err:
            notes.append(f"{f['name']}: {err}")
    return list({p["handle"]: p for p in found}.values()), notes
