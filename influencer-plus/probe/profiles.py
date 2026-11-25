#!/usr/bin/env python3
"""Public profile reader — the app's own crawler for creator pages, used to
fill gaps the Apify actors leave and to CROSS-CHECK their numbers on a sample.

  instagram  www.instagram.com/api/v1/users/web_profile_info (the JSON the
             public profile page itself loads) — followers, bio, category,
             business flag, 12 latest posts with likes/comments/views
  tiktok     the public profile page's embedded rehydration JSON — followers,
             likes, videos, bio, verified, and the account REGION when present;
             plain HTTP first, a real headless Chrome (Selenium) if the page
             needs JavaScript
  youtube    the public channel page's ytInitialData — subscribers, videos,
             country (About panel), description

Human pace: one profile at a time per platform, 1.2–2.6 s randomised gaps, a
consistent Chrome identity. A login wall, 401/429 or challenge page STOPS that
platform for the rest of the run and is reported — never bypassed, no
accounts, no CAPTCHA solving.

usage: profiles.py --jobs jobs.json --out out.json [--selenium 1]
jobs: [{"platform":"tiktok","handle":"name"}, ...]
"""
import argparse, json, random, re, ssl, sys, time, urllib.request, urllib.error

try:
    import certifi
    CTX = ssl.create_default_context(cafile=certifi.where())
except Exception:
    CTX = ssl.create_default_context()

UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36'
BASE_H = {'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9', 'sec-ch-ua': '"Chromium";v="141", "Google Chrome";v="141", "Not?A_Brand";v="99"',
          'sec-ch-ua-mobile': '?0', 'sec-ch-ua-platform': '"macOS"'}
CHALLENGE = re.compile(r'captcha|verify you are human|challenge-platform|login_required|"require_login":true|accounts/login', re.I)


class Stop(Exception):
    pass


def get(url, headers=None, timeout=25):
    req = urllib.request.Request(url, headers={**BASE_H, **(headers or {})})
    try:
        with urllib.request.urlopen(req, context=CTX, timeout=timeout) as r:
            return r.status, r.read(3_000_000).decode('utf-8', 'replace'), r.geturl()
    except urllib.error.HTTPError as e:
        return e.code, (e.read(200000) or b'').decode('utf-8', 'replace'), url


def num(x):
    try:
        return int(x)
    except Exception:
        return None


def parse_count(s):
    """'1.2M subscribers' → 1200000."""
    m = re.search(r'([\d.,]+)\s*([KMB])?', str(s or ''), re.I)
    if not m:
        return None
    v = float(m.group(1).replace(',', ''))
    return int(v * {'K': 1e3, 'M': 1e6, 'B': 1e9}.get((m.group(2) or '').upper(), 1))


def instagram(handle):
    st, body, _ = get(f'https://www.instagram.com/api/v1/users/web_profile_info/?username={handle}',
                      {'X-IG-App-ID': '936619743392459', 'Accept': '*/*', 'Referer': f'https://www.instagram.com/{handle}/', 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'X-Requested-With': 'XMLHttpRequest'})
    if st in (401, 403, 429) or CHALLENGE.search(body[:3000]):
        raise Stop(f'instagram answered {st} / login wall — stopped (not bypassed)')
    if st == 404:
        return {'missing': True}
    try:
        u = json.loads(body)['data']['user']
    except Exception:
        raise Stop(f'instagram returned no profile JSON (status {st}) — stopped')
    if not u:
        return {'missing': True}
    posts = []
    for e in ((u.get('edge_owner_to_timeline_media') or {}).get('edges') or [])[:12]:
        n = e.get('node') or {}
        cap = ((((n.get('edge_media_to_caption') or {}).get('edges') or [{}])[0].get('node') or {}).get('text') or '')
        posts.append({'likes': (n.get('edge_liked_by') or n.get('edge_media_preview_like') or {}).get('count'), 'comments': (n.get('edge_media_to_comment') or {}).get('count'),
                      'views': n.get('video_view_count'), 'caption': cap[:1500], 'timestamp': n.get('taken_at_timestamp'), 'is_video': n.get('is_video'),
                      'sponsored': bool(n.get('is_paid_partnership')), 'sponsors': [((s.get('node') or {}).get('sponsor') or {}).get('username') for s in ((n.get('edge_media_to_sponsor_user') or {}).get('edges') or [])],
                      'url': f"https://www.instagram.com/p/{n.get('shortcode')}/", 'location': (n.get('location') or {}).get('name')})
    return {'handle': u.get('username'), 'name': u.get('full_name'), 'bio': u.get('biography'), 'followers': (u.get('edge_followed_by') or {}).get('count'),
            'following': (u.get('edge_follow') or {}).get('count'), 'posts_count': (u.get('edge_owner_to_timeline_media') or {}).get('count'), 'verified': u.get('is_verified'),
            'private': u.get('is_private'), 'business': u.get('is_business_account'), 'category': u.get('category_name') or u.get('business_category_name'),
            'external_url': u.get('external_url'), 'posts': posts, 'source': 'instagram public profile JSON'}


def tiktok_from_html(html):
    m = re.search(r'<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>(.*?)</script>', html, re.S)
    if not m:
        return None
    d = json.loads(m.group(1))
    info = (((d.get('__DEFAULT_SCOPE__') or {}).get('webapp.user-detail') or {}).get('userInfo') or {})
    u, s = info.get('user') or {}, info.get('stats') or info.get('statsV2') or {}
    if not u:
        return {'missing': True}
    return {'handle': u.get('uniqueId'), 'name': u.get('nickname'), 'bio': u.get('signature'), 'verified': u.get('verified'), 'private': u.get('privateAccount'),
            'region': u.get('region') or None, 'language': u.get('language') or None, 'followers': num(s.get('followerCount')), 'following': num(s.get('followingCount')),
            'likes_total': num(s.get('heartCount') or s.get('heart')), 'videos': num(s.get('videoCount')), 'bio_link': (u.get('bioLink') or {}).get('link'), 'source': 'tiktok public profile page'}


def tiktok(handle, use_selenium, state):
    try:
        st, body, _ = get(f'https://www.tiktok.com/@{handle}', {'Accept': 'text/html', 'Sec-Fetch-Dest': 'document', 'Sec-Fetch-Mode': 'navigate'}, timeout=15)
    except Exception:
        st, body = 0, ''   # plain HTTP stalled: let the real browser try
    if st in (403, 429):
        raise Stop(f'tiktok answered {st} — stopped (not bypassed)')
    r = tiktok_from_html(body) if st == 200 else None
    if (r is None or r.get('missing')) and use_selenium:
        d = state.get('driver') or start_driver(state)
        try:
            d.get(f'https://www.tiktok.com/@{handle}')
        except Exception:
            raise Stop('tiktok.com does not load from this network (TikTok is blocked in some countries, e.g. India) — the Apify cloud crawler covers TikTok')
        time.sleep(2.5)
        html = d.page_source
        if CHALLENGE.search(html[:20000]) and 'webapp.user-detail' not in html:
            raise Stop('tiktok showed a verification page — stopped (not solved)')
        r = tiktok_from_html(html)
    return r or {'missing': st == 404, 'error': f'no profile data (status {st})'}


def youtube(handle):
    path = handle if handle.startswith('UC') and len(handle) == 24 else ('@' + handle.lstrip('@'))
    url = f'https://www.youtube.com/channel/{path}' if path.startswith('UC') else f'https://www.youtube.com/{path}'
    st, body, _ = get(url + '/about', {'Accept': 'text/html', 'Cookie': 'CONSENT=YES+1; SOCS=CAI'})
    if st in (403, 429) or 'consent.youtube.com' in body[:5000]:
        raise Stop(f'youtube answered {st} / consent wall — stopped')
    if st == 404:
        return {'missing': True}
    out = {'source': 'youtube public channel page'}
    m = re.search(r'"subscriberCountText":\{[^}]*?"simpleText":"([^"]+)"', body) or re.search(r'"subscriberCountText":"([^"]+)"', body) or re.search(r'([\d.,]+[KMB]?) subscribers', body)
    if m:
        out['followers'] = parse_count(m.group(1))
    m = re.search(r'"country":"([^"]+)"', body)
    if m:
        out['country_text'] = m.group(1)
    m = re.search(r'"channelId":"(UC[\w-]{22})"', body)
    if m:
        out['channel_id'] = m.group(1)
    m = re.search(r'([\d,]+) videos', body)
    if m:
        out['videos'] = num(m.group(1).replace(',', ''))
    m = re.search(r'<meta name="description" content="([^"]*)"', body)
    if m:
        out['bio'] = m.group(1)[:1500]
    m = re.search(r'<meta property="og:title" content="([^"]*)"', body)
    if m:
        out['name'] = m.group(1)
    return out


def start_driver(state):
    from selenium import webdriver
    from selenium.webdriver.chrome.options import Options
    o = Options()
    for a in ('--headless=new', '--no-first-run', '--disable-extensions', '--disable-dev-shm-usage', '--mute-audio', '--window-size=1366,900', f'--user-agent={UA}', '--lang=en-US'):
        o.add_argument(a)
    d = webdriver.Chrome(options=o)
    d.set_page_load_timeout(40)
    state['driver'] = d
    return d


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--jobs', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--selenium', default='1')
    a = ap.parse_args()
    jobs = json.load(open(a.jobs))
    res, stopped, state = [], {}, {}
    fn = {'instagram': lambda h: instagram(h), 'tiktok': lambda h: tiktok(h, a.selenium == '1', state), 'youtube': lambda h: youtube(h)}
    try:
        for i, j in enumerate(jobs):
            p, h = j.get('platform'), str(j.get('handle') or '').lstrip('@')
            if p not in fn or p in stopped or not h:
                continue
            t0 = time.time()
            try:
                r = fn[p](h)
                res.append({'platform': p, 'handle': h.lower(), **(r or {}), 'ms': int((time.time() - t0) * 1000)})
            except Stop as e:
                stopped[p] = str(e)
            except Exception as e:
                res.append({'platform': p, 'handle': h.lower(), 'error': f'{type(e).__name__}: {e}'[:200]})
            print(json.dumps({'progress': i + 1, 'of': len(jobs)}), flush=True)
            time.sleep(random.uniform(1.2, 2.6))
    finally:
        if state.get('driver'):
            try:
                state['driver'].quit()
            except Exception:
                pass
        with open(a.out, 'w') as f:
            json.dump({'profiles': res, 'stopped': stopped}, f)


if __name__ == '__main__':
    main()
