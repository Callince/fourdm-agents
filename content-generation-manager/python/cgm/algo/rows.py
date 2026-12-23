"""Shared by the Authority + AI packages (algo, backlinks, aivis, local, eeat, media): read the temp CSV the agent
exported (ctx.csv) into pandas, delete it, and return None when it is missing or has no rows."""
import os


def read_rows(path, keep=False, **kw):
    import pandas as pd
    if not path or not os.path.exists(path):
        return None
    try:
        df = pd.read_csv(path, keep_default_na=False, na_values=[""], **kw)
    except pd.errors.EmptyDataError:   # a query with no rows writes a file with no header
        df = None
    finally:
        if not keep:
            try:
                os.remove(path)
            except OSError:
                pass
    return df if df is not None and len(df) else None
