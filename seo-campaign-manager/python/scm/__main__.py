"""Dispatcher:  python -m scm <command>   (JSON on stdin → one JSON document on stdout).

Each sub-package of pcm exposes COMMANDS = {"command_name": callable(input: dict) -> jsonable}.
Sub-packages must import heavy libraries (scrapy, selenium, sklearn, pandas) INSIDE their
functions, never at module top level, so every command starts fast and a missing optional
dependency only breaks the command that needs it.
"""
import importlib, json, pkgutil, sys, traceback
import scm
from scm.util import to_jsonable, log


def registry():
    cmds, broken = {}, {}
    for m in pkgutil.iter_modules(scm.__path__):
        if m.name.startswith("_") or m.name == "util":
            continue
        try:
            mod = importlib.import_module("scm." + m.name)
            for name, fn in getattr(mod, "COMMANDS", {}).items():
                cmds[name] = fn
        except Exception as e:  # one broken package must not hide the others
            broken[m.name] = "%s: %s" % (type(e).__name__, e)
    return cmds, broken


def _die_with_parent():
    """If the app that started this command goes away (a restart, a stop), end this process and everything it
    started — a crawler or a browser must never be left running on its own."""
    import os, signal, threading, time
    parent = os.getppid()

    def watch():
        while True:
            time.sleep(2)
            if os.getppid() != parent:
                try:
                    os.killpg(os.getpgrp(), signal.SIGKILL)
                except Exception:
                    os._exit(1)
    threading.Thread(target=watch, daemon=True).start()


def main():
    _die_with_parent()
    if len(sys.argv) < 2:
        cmds, broken = registry()
        print(json.dumps({"ok": True, "data": {"commands": sorted(cmds), "broken": broken}}))
        return 0
    name = sys.argv[1]
    cmds, broken = registry()
    if name not in cmds:
        print(json.dumps({"ok": False, "error": "unknown command %r (have: %s; broken packages: %s)" % (name, ", ".join(sorted(cmds)), broken or "none")}))
        return 2
    raw = sys.stdin.read()
    try:
        payload = json.loads(raw) if raw.strip() else {}
    except Exception as e:
        print(json.dumps({"ok": False, "error": "stdin is not JSON: %s" % e}))
        return 2
    # Anything a library prints must not corrupt the single JSON document on stdout.
    real_stdout, sys.stdout = sys.stdout, sys.stderr
    try:
        if isinstance(payload, dict) and "_relevance" in payload:
            # the brand relevance gate: built once here, reached by every command through scm.relevance.active()
            from scm import relevance
            relevance.activate(payload.pop("_relevance"))
        data = cmds[name](payload)
        out = json.dumps({"ok": True, "data": to_jsonable(data)}, allow_nan=False)
        code = 0
    except Exception as e:
        log(traceback.format_exc())
        tb = traceback.extract_tb(e.__traceback__)
        where = " (%s:%d)" % (tb[-1].filename.split("/scm/")[-1], tb[-1].lineno) if tb else ""
        out = json.dumps({"ok": False, "error": "%s: %s%s" % (type(e).__name__, e, where)})
        code = 1
    sys.stdout = real_stdout
    sys.stdout.write(out)
    sys.stdout.flush()
    return code


if __name__ == "__main__":
    sys.exit(main())
