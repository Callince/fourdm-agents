#!/usr/bin/env python3
"""Web search through OpenRouter's web plugin (the Exa engine).

DuckDuckGo answers a datacenter IP with its bot check (HTTP 202 and an
/anomaly/ image challenge), so a browser on the server saw no results at all
and every study's brand research and market-leader search came back empty.
This is a paid, sanctioned search API instead: about $0.007 a search, billed
to the OpenRouter key the app already uses (lib/probe.js passes it in).

    search('best spa brands') -> ([{'href', 'title', 'snippet'}, ...], cost_usd)
"""
import json
import os
import urllib.error
import urllib.request

# The model only carries the search; its reply is ignored and the results are
# read from the citations OpenRouter attaches. Any cheap text model will do.
MODEL = os.environ.get('AP_SEARCH_MODEL', 'mistralai/mistral-nemo')


def search(q, n=8, timeout=60):
    key = os.environ.get('OPENROUTER_API_KEY', '').strip()
    if not key:
        raise RuntimeError('web search needs an OpenRouter key (Settings → keys)')
    body = {'model': MODEL, 'max_tokens': 200, 'usage': {'include': True},
            'plugins': [{'id': 'web', 'engine': 'exa', 'max_results': n}],
            'messages': [{'role': 'user', 'content': 'Search the web for: %s\nReply with one line per result: its URL.' % q}]}
    req = urllib.request.Request('https://openrouter.ai/api/v1/chat/completions', data=json.dumps(body).encode(),
                                 headers={'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json'})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            data = json.load(r)
    except urllib.error.HTTPError as e:
        raise RuntimeError('OpenRouter search HTTP %d: %s' % (e.code, e.read()[:160].decode('utf-8', 'replace')))
    msg = ((data.get('choices') or [{}])[0].get('message') or {})
    out, seen = [], set()
    for a in msg.get('annotations') or []:
        c = a.get('url_citation') or {}
        u = c.get('url') or ''
        if u.startswith('http') and u not in seen:
            seen.add(u)
            out.append({'href': u, 'title': ' '.join((c.get('title') or '').split())[:160],
                        'snippet': ' '.join((c.get('content') or '').split())[:400]})
    return out, float((data.get('usage') or {}).get('cost') or 0)


if __name__ == '__main__':
    import sys
    rows, cost = search(' '.join(sys.argv[1:]) or 'best spa and wellness brands')
    assert rows and all(r['href'].startswith('http') for r in rows), rows
    print(len(rows), 'results, $%.4f' % cost)
    for r in rows:
        print(' ', r['href'], '|', r['title'][:60])
