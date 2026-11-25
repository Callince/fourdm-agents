"""tvgrab+ capture session: opens a YouTube channel in Chrome, plays it full screen
and saves a TV-style frame at a fixed interval until the band closes.

The frame comes straight off the <video> element through a canvas, so it is the
broadcast picture only: no player controls, title bar, watermark or page. If the
canvas is ever refused, the fallback hides every player overlay and screenshots
the video element. Frames are letterboxed to 16:9 and written as 1920x1080 JPEGs.

stdout carries one JSON event per line for the Node server:
  {"ev":"status", ...}  {"ev":"grab", ...}  {"ev":"skip", ...}  {"ev":"log", ...}
Exit codes: 0 band finished · 3 target ended/unplayable (server re-resolves) · 1 error
"""
import argparse, base64, io, json, os, shutil, signal, sys, tempfile, time
from datetime import datetime

from PIL import Image
from selenium import webdriver
from selenium.common.exceptions import TimeoutException, WebDriverException
from selenium.webdriver.common.by import By
from selenium.webdriver.common.action_chains import ActionChains

UA = ('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 '
      '(KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36')

STATE_JS = """
const v = document.querySelector('video.html5-main-video') || document.querySelector('video');
const p = document.getElementById('movie_player');
if (!v) return {ok:false};
let vd = null; try { vd = p && p.getVideoData ? p.getVideoData() : null; } catch(e) {}
// YouTube keeps a hidden .ytp-error in the DOM at all times; only a visible one counts
const errEl = document.querySelector('.ytp-error');
const err = errEl && errEl.offsetHeight > 0 && getComputedStyle(errEl).display !== 'none' ? errEl : null;
return {ok:true, rs:v.readyState, t:v.currentTime, w:v.videoWidth, h:v.videoHeight, paused:v.paused,
  ended:v.ended, ad: !!(p && (p.classList.contains('ad-showing') || p.classList.contains('ad-interrupting'))),
  vid: vd && vd.video_id, title: vd && vd.title, author: vd && vd.author, live: !!(vd && vd.isLive),
  error: err ? (err.innerText || 'player error').trim().slice(0,160) : null};
"""

CANVAS_JS = """
const v = document.querySelector('video.html5-main-video') || document.querySelector('video');
if (!v || v.readyState < 2 || !v.videoWidth) return {err:'not-ready'};
const c = document.createElement('canvas'); c.width = v.videoWidth; c.height = v.videoHeight;
c.getContext('2d').drawImage(v, 0, 0);
try { return {data: c.toDataURL('image/jpeg', 0.95), w: c.width, h: c.height}; }
catch (e) { return {err: 'canvas:' + e.message}; }
"""

# Everything YouTube paints over the picture. Used only by the screenshot fallback,
# and also applied in visible mode so the on-screen window looks like a TV.
HIDE_CSS = """
(() => { if (document.getElementById('tvgrab-css')) return;
const s = document.createElement('style'); s.id = 'tvgrab-css';
s.textContent = `.ytp-chrome-top,.ytp-chrome-bottom,.ytp-gradient-top,.ytp-gradient-bottom,.ytp-watermark,
.iv-branding,.ytp-ce-element,.ytp-cards-teaser,.ytp-paid-content-overlay,.ytp-pause-overlay,.ytp-spinner,
.ytp-bezel,.ytp-bezel-text-wrapper,.ytp-tooltip,.ytp-iv-video-content,.annotation,.ytp-caption-window-container,
.ytp-player-content,.ytp-show-cards-title,.ytp-chapter-container,.ytp-overlay,.branding-img,.ytp-suggested-action,
.ytp-featured-product,.ytp-autonav-endscreen-countdown-overlay,.ytp-videowall-still,.ytp-fullscreen-grid
{display:none!important;opacity:0!important}
#movie_player,.html5-video-player{background:#000!important;cursor:none!important}`;
document.head.appendChild(s); })();
"""

QUALITY_JS = """
const p = document.getElementById('movie_player');
try { const l = p.getAvailableQualityLevels(); const best = l.find(q => q !== 'auto');
  if (best) { p.setPlaybackQualityRange(best, best); return best; } } catch (e) {}
return null;
"""

PLAY_JS = """
const v = document.querySelector('video'); if (!v) return false;
v.muted = true; if (v.paused) { v.play().catch(()=>{}); }
const c = document.querySelector('yt-confirm-dialog-renderer #confirm-button, ytd-popup-container #confirm-button button');
if (c) c.click();  // "Video paused. Continue watching?"
return true;
"""

SKIP_AD_JS = """
const b = document.querySelector('.ytp-skip-ad-button, .ytp-ad-skip-button, .ytp-ad-skip-button-modern, button[id^="skip-button"]');
if (b) { b.click(); return true; } return false;
"""

running = True
driver = None
profile_dir = None


def emit(ev, **kw):
    kw['ev'] = ev
    sys.stdout.write(json.dumps(kw, ensure_ascii=False) + '\n')
    sys.stdout.flush()


def log(msg):
    emit('log', msg=msg)


def stop(*_):
    global running
    running = False


def cleanup():
    global driver
    if driver is not None:
        try:
            driver.quit()
        except Exception:
            pass
        driver = None
    if profile_dir:
        shutil.rmtree(profile_dir, ignore_errors=True)


def real_ua():
    """The UA must name the Chrome that is actually running: a stale version next to
    Chrome's own client hints is a bot signal, and YouTube answers it with
    'Something went wrong'."""
    import re, subprocess
    try:
        out = subprocess.run(['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '--version'],
                             capture_output=True, text=True, timeout=10).stdout
        major = re.search(r'(\d+)\.\d+\.\d+', out).group(1)
        return UA.replace('Chrome/141.0.0.0', f'Chrome/{major}.0.0.0')
    except Exception:
        return UA


def build(visible):
    global profile_dir
    profile_dir = tempfile.mkdtemp(prefix='tvgrab-chrome-')
    o = webdriver.ChromeOptions()
    o.page_load_strategy = 'eager'  # the default waits ~85 s for every ad/analytics script
    if not visible:
        o.add_argument('--headless=new')
    o.add_argument('--window-size=1920,1080')
    o.add_argument('--start-fullscreen')
    o.add_argument('--autoplay-policy=no-user-gesture-required')
    o.add_argument('--mute-audio')
    o.add_argument('--lang=en-IN')
    o.add_argument(f'--user-agent={real_ua()}')
    o.add_argument(f'--user-data-dir={profile_dir}')
    o.add_argument('--no-first-run')
    o.add_argument('--no-default-browser-check')
    o.add_argument('--disable-notifications')
    # keep decoding frames when the window is hidden or occluded
    o.add_argument('--disable-background-timer-throttling')
    o.add_argument('--disable-backgrounding-occluded-windows')
    o.add_argument('--disable-renderer-backgrounding')
    # Chrome on macOS clones its 2 GB bundle into /var/folders per launch and
    # leaks it when killed (filled the disk once). Never clone.
    o.add_argument('--disable-features=MacAppCodeSignClone,Translate,MediaRouter')
    o.add_experimental_option('excludeSwitches', ['enable-automation'])
    o.add_argument('--disable-blink-features=AutomationControlled')
    d = webdriver.Chrome(options=o)
    d.set_page_load_timeout(45)
    d.set_script_timeout(30)
    return d


def handle_consent(d):
    if 'consent.' not in d.current_url:
        return
    for label in ('Reject all', 'Reject', 'Accept all'):
        try:
            d.find_element(By.XPATH, f'//button[.//span[contains(., "{label}")] or contains(., "{label}")]').click()
            time.sleep(2)
            return
        except Exception:
            continue


class Target:
    """Where the picture plays. Normally the app's own player.html, which embeds the
    video (YouTube refuses embeds with no hosting page). The embed loads in ~10 s;
    the full watch page takes 45-85 s on this Mac, so it is only the fallback for
    channels that switch embedding off."""

    def __init__(self, player_url, watch_url):
        self.player_url, self.watch_url = player_url, watch_url
        self.mode = 'embed' if player_url else 'watch'

    def open(self, d):
        url = self.player_url if self.mode == 'embed' else self.watch_url
        try:
            d.get(url)
        except TimeoutException:
            pass  # the player is usually up even when the page never "finishes"
        if self.mode == 'watch':
            handle_consent(d)
            if '/watch' not in d.current_url:  # a channel /videos page: click the first video
                try:
                    d.find_element(By.CSS_SELECTOR, 'ytd-rich-item-renderer a#thumbnail, a#video-title-link').click()
                except Exception:
                    pass
        self.enter(d)

    def enter(self, d):
        if self.mode != 'embed':
            return
        d.switch_to.default_content()
        for _ in range(20):
            try:
                d.switch_to.frame(d.find_element(By.ID, 'yt'))
                return
            except Exception:
                time.sleep(0.5)

    def fallback(self, d):
        """Embedding refused: move to the watch page. Returns False if already there."""
        if self.mode == 'watch' or not self.watch_url:
            return False
        self.mode = 'watch'
        d.switch_to.default_content()
        self.open(d)
        return True


EMBED_REFUSED = ('unavailable', 'disabled', 'configuration', 'owner', 'not available', 'sign in')


def state(d):
    try:
        return d.execute_script(STATE_JS) or {'ok': False}
    except WebDriverException:
        return {'ok': False}


def wait_playing(d, timeout=75):
    """Block until the main video is decoding frames. Returns final state."""
    t0 = time.time()
    last_t, s, hq = None, {'ok': False}, False
    while running and time.time() - t0 < timeout:
        s = state(d)
        if s.get('ok'):
            if s.get('error'):
                return s
            if not hq:  # ask for the top quality the moment levels are known: 1080p from the start
                try:
                    hq = bool(d.execute_script(QUALITY_JS))
                except WebDriverException:
                    pass
            if s.get('ad'):
                d.execute_script(SKIP_AD_JS)
            elif s.get('paused'):
                d.execute_script(PLAY_JS)
            if s.get('rs', 0) >= 2 and s.get('w') and not s.get('ad') and last_t is not None and s['t'] > last_t:
                return s
            last_t = s.get('t')
        time.sleep(1)
    return s


def tune(d, target):
    """Open the target and wait for picture; fall back from embed to watch page."""
    target.open(d)
    s = wait_playing(d)
    err = (s.get('error') or '').lower()
    if (err and any(k in err for k in EMBED_REFUSED)) or not (s.get('ok') and s.get('w')):
        if target.fallback(d):
            emit('status', state='tuning', detail='embedding refused — opening the full watch page')
            s = wait_playing(d, timeout=120)
    return s


def go_fullscreen(d, target):
    try:
        d.switch_to.default_content()
        d.fullscreen_window()
    except Exception:
        pass
    if target.mode == 'watch':
        try:  # the player's own full screen ('f'), so a visible window is picture-only
            player = d.find_element(By.ID, 'movie_player')
            ActionChains(d).move_to_element(player).click(player).perform()
            time.sleep(0.4)
            player.send_keys('f')
        except Exception:
            pass
    target.enter(d)
    try:
        d.execute_script(PLAY_JS)
        d.execute_script(HIDE_CSS)
        d.execute_script(QUALITY_JS)
    except Exception:
        pass


def to_tv(img, size):
    """Letterbox/pillarbox onto black 16:9 and scale to the TV raster."""
    W, H = size
    img = img.convert('RGB')
    r = min(W / img.width, H / img.height)
    nw, nh = max(1, round(img.width * r)), max(1, round(img.height * r))
    if (nw, nh) != img.size:
        img = img.resize((nw, nh), Image.LANCZOS)
    if (nw, nh) == (W, H):
        return img
    canvas = Image.new('RGB', (W, H), (0, 0, 0))
    canvas.paste(img, ((W - nw) // 2, (H - nh) // 2))
    return canvas


def dhash(img):
    g = img.convert('L').resize((9, 8), Image.BILINEAR)
    px = list(g.getdata())
    bits = 0
    for row in range(8):
        for col in range(8):
            bits = (bits << 1) | (1 if px[row * 9 + col] > px[row * 9 + col + 1] else 0)
    return f'{bits:016x}'


def luminance(img):
    g = img.convert('L').resize((64, 36))
    px = list(g.getdata())
    return round(sum(px) / len(px), 1)


def grab_frame(d):
    r = d.execute_script(CANVAS_JS) or {}
    if r.get('data'):
        raw = base64.b64decode(r['data'].split(',', 1)[1])
        return Image.open(io.BytesIO(raw)), 'canvas'
    # fallback: overlays hidden, element screenshot of the video
    d.execute_script(HIDE_CSS)
    el = d.find_element(By.CSS_SELECTOR, 'video')
    return Image.open(io.BytesIO(el.screenshot_as_png)), 'element'


def save(img, out_dir, thumb_dir, size, quality, when):
    name = when.strftime('%Y-%m-%d_%H-%M-%S') + '.jpg'
    tv = to_tv(img, size)
    path = os.path.join(out_dir, name)
    tmp = path + '.part'
    tv.save(tmp, 'JPEG', quality=quality, optimize=True, progressive=True)
    os.replace(tmp, path)  # never leave a half-written file in the folder
    th = tv.copy()
    th.thumbnail((480, 270), Image.LANCZOS)
    th.save(os.path.join(thumb_dir, name), 'JPEG', quality=80)
    return name, tv, os.path.getsize(path)


def free_mb(path):
    st = os.statvfs(path)
    return st.f_bavail * st.f_frsize / 1048576


def main():
    global driver
    ap = argparse.ArgumentParser()
    ap.add_argument('--url', default='', help='player.html URL (embed)')
    ap.add_argument('--watch', default='', help='watch-page URL, the fallback')
    ap.add_argument('--out', help='grab folder')
    ap.add_argument('--thumbs', help='thumbnail folder')
    ap.add_argument('--freq', type=float, default=60)
    ap.add_argument('--anchor', type=float, default=0, help='band start, epoch ms')
    ap.add_argument('--until', type=float, default=0, help='band end, epoch ms')
    ap.add_argument('--visible', type=int, default=0)
    ap.add_argument('--width', type=int, default=1920)
    ap.add_argument('--height', type=int, default=1080)
    ap.add_argument('--quality', type=int, default=90)
    ap.add_argument('--min-free-mb', type=float, default=1024)
    ap.add_argument('--once', help='write ONE frame to this path and exit (channel preview)')
    a = ap.parse_args()

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    parent = os.getppid()
    size = (a.width, a.height)

    try:
        emit('status', state='launching')
        driver = build(a.visible)
        target = Target(a.url, a.watch)
        emit('status', state='tuning')
        s = tune(driver, target)
        if s.get('error') or not (s.get('ok') and s.get('w')):
            emit('ended', reason=s.get('error') or 'video did not start playing')
            return 3
        go_fullscreen(driver, target)
        emit('status', state='playing', title=s.get('title'), vid=s.get('vid'), author=s.get('author'), live=s.get('live'), mode=target.mode)

        if a.once:
            for _ in range(12):  # give the quality switch a moment to land
                if (state(driver).get('h') or 0) >= 720:
                    break
                time.sleep(1)
            img, method = grab_frame(driver)
            tv = to_tv(img, size)
            tv.save(a.once, 'JPEG', quality=88)
            emit('grab', file=a.once, method=method, src_w=img.width, src_h=img.height, title=s.get('title'), live=s.get('live'))
            return 0

        os.makedirs(a.out, exist_ok=True)
        os.makedirs(a.thumbs, exist_ok=True)
        freq_ms = max(5.0, a.freq) * 1000
        anchor = a.anchor or time.time() * 1000
        done = set()
        last_t, stall_since, reloads = None, None, 0
        last_hash = None

        while running:
            now = time.time() * 1000
            if a.until and now >= a.until:
                emit('ended', reason='band finished')
                return 0
            if os.getppid() != parent:  # server died: do not keep recording unsupervised
                emit('ended', reason='server went away')
                return 1

            s = state(driver)
            # ---- playback health -------------------------------------------
            if not s.get('ok') or s.get('error'):
                emit('status', state='error', detail=s.get('error') or 'player missing')
                if reloads >= 3:
                    emit('ended', reason=s.get('error') or 'player keeps failing')
                    return 3
                reloads += 1
                tune(driver, target)
                go_fullscreen(driver, target)
                continue
            if s.get('ended') and not s.get('live'):
                time.sleep(3)  # uploads playlist autoplays the next video
                if state(driver).get('ended'):
                    emit('ended', reason='video ended')
                    return 3
            if s.get('ad'):
                driver.execute_script(SKIP_AD_JS)
            elif s.get('paused'):
                driver.execute_script(PLAY_JS)
            if last_t is not None and s.get('t') == last_t and not s.get('ad'):
                stall_since = stall_since or now
                if now - stall_since > 30000:
                    emit('status', state='stalled', detail='picture frozen 30 s — reloading')
                    if reloads >= 3:
                        emit('ended', reason='stream keeps stalling')
                        return 3
                    reloads += 1
                    stall_since = None
                    tune(driver, target)
                    go_fullscreen(driver, target)
                    continue
            else:
                stall_since = None
            last_t = s.get('t')

            # ---- is a grab due? -------------------------------------------
            k = int((now - anchor) // freq_ms) if now >= anchor else -1
            due_at = anchor + k * freq_ms
            grace = max(freq_ms / 2, 30000)
            if k >= 0 and k not in done and now - due_at <= grace:
                if s.get('ad'):
                    if now - due_at > min(grace, freq_ms * 0.8) - 1500:
                        done.add(k)
                        emit('skip', reason='YouTube ad on screen', tick=k)
                    time.sleep(1)
                    continue
                if s.get('rs', 0) < 2 or not s.get('w'):
                    time.sleep(0.5)
                    continue
                if free_mb(a.out) < a.min_free_mb:
                    done.add(k)
                    emit('skip', reason=f'disk almost full (< {int(a.min_free_mb)} MB free)', tick=k)
                    continue
                try:
                    when = datetime.now()
                    img, method = grab_frame(driver)
                    name, tv, nbytes = save(img, a.out, a.thumbs, size, a.quality, when)
                    h = dhash(tv)
                    emit('grab', file=name, tick=k, w=tv.width, h=tv.height, src_w=img.width, src_h=img.height,
                         bytes=nbytes, method=method, lum=luminance(tv), dhash=h, same_as_prev=(h == last_hash),
                         title=s.get('title'), vid=s.get('vid'), live=s.get('live'), t=int(when.timestamp() * 1000))
                    last_hash = h
                    done.add(k)
                    reloads = 0
                except Exception as e:
                    emit('skip', reason=f'capture failed: {e}'[:200], tick=k)
                    done.add(k)
                continue
            if k >= 0 and k not in done and now - due_at > grace:
                done.add(k)  # e.g. the Mac was asleep; never back-fill with a late frame
                emit('skip', reason='missed (machine busy or asleep)', tick=k)

            # sleep until the next tick or the next health check, whichever first
            nxt = anchor + (k + 1) * freq_ms
            time.sleep(max(0.2, min(2.0, (nxt - time.time() * 1000) / 1000)))
        emit('ended', reason='stopped')
        return 0
    except Exception as e:
        emit('ended', reason=f'{type(e).__name__}: {e}'[:300])
        return 1
    finally:
        cleanup()


if __name__ == '__main__':
    sys.exit(main())
