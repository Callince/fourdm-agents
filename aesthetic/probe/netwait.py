"""Is the network there, and if not, wait for it — the Python half.

The browser side matters more than the Node side, because a page that fails to
load while WE are offline would otherwise be written down as a fault in the
CLIENT'S SITE. "This page did not load" is a finding; "our Wi-Fi dropped" is
not, and the two are indistinguishable from inside Chrome.

Same approach as lib/online.js: a bare TCP connect, one to a literal IP (is
there a route at all) and one to a hostname (does DNS work), so it costs
nothing and needs no credentials.
"""
import os
import re
import socket
import time

PROBES = [('1.1.1.1', 443, 'route'), ('8.8.8.8', 443, 'route'),
          ('openrouter.ai', 443, 'name'), ('api.anthropic.com', 443, 'name')]
CACHE_SECONDS = 2.5
_last = {'at': 0.0, 'online': True, 'detail': 'not checked yet'}

# The same outage simulation the Node side honours, so one environment variable
# exercises the whole chain.
_SIM = float(os.environ.get('AP_SIMULATE_OFFLINE') or 0)
_SIM_UNTIL = float(os.environ.get('AP_SIMULATE_OFFLINE_UNTIL') or 0)
_sim_from = [0.0]

NET_ERR = re.compile(
    r'ERR_INTERNET_DISCONNECTED|ERR_NAME_NOT_RESOLVED|ERR_NAME_RESOLUTION_FAILED|ERR_ADDRESS_UNREACHABLE|'
    r'ERR_NETWORK_CHANGED|ERR_CONNECTION_(?:REFUSED|RESET|CLOSED|TIMED_OUT|FAILED)|ERR_PROXY_CONNECTION_FAILED|'
    r'ERR_TUNNEL_CONNECTION_FAILED|ENOTFOUND|EAI_AGAIN|ENETUNREACH|ENETDOWN|EHOSTUNREACH|'
    r'Temporary failure in name resolution|Network is unreachable|nodename nor servname', re.I)


def is_net_error(x):
    """Could this be OUR network rather than the other end?"""
    return bool(NET_ERR.search(str(x or '')))


def _tcp(host, port, timeout=4.0):
    try:
        s = socket.create_connection((host, port), timeout=timeout)
        s.close()
        return True
    except Exception:
        return False


def online(force=False):
    if _SIM_UNTIL and time.time() < _SIM_UNTIL:
        _last.update({'at': time.time(), 'online': False,
                      'detail': 'simulated outage (until %s)' % time.strftime('%H:%M:%S', time.localtime(_SIM_UNTIL))})
        return False
    if _SIM:
        if not _sim_from[0]:
            _sim_from[0] = time.time()
        if time.time() - _sim_from[0] < _SIM:
            _last.update({'at': time.time(), 'online': False,
                          'detail': 'simulated outage (AP_SIMULATE_OFFLINE=%gs)' % _SIM})
            return False
    if not force and time.time() - _last['at'] < CACHE_SECONDS:
        return _last['online']
    route = any(_tcp(h, p) for h, p, k in PROBES if k == 'route')
    name = any(_tcp(h, p) for h, p, k in PROBES if k == 'name') if route else False
    ok = route and name
    _last.update({'at': time.time(), 'online': ok,
                  'detail': 'reachable' if ok else ('no route to the internet' if not route
                            else 'a route exists but no host name resolves — DNS, a proxy or a captive portal')})
    return ok


def wait_for_network(on_log=None, where='', max_seconds=0, should_stop=None):
    """Block until the network is back. Returns the seconds waited.

    `max_seconds=0` means wait indefinitely, which is the instruction: a study
    pauses for an outage, it does not fail because of one. `should_stop` lets
    the caller break out (the harness passes its cancellation check).
    """
    if online(force=True):
        return 0.0
    start = time.time()
    if on_log:
        on_log('Network unavailable%s — %s. Waiting; the measurement resumes where it stopped.'
               % (' during ' + where if where else '', _last['detail']))
    announced = 0.0
    while True:
        if should_stop and should_stop():
            raise KeyboardInterrupt('stopped while waiting for the network')
        down = time.time() - start
        if max_seconds and down > max_seconds:
            raise TimeoutError('network unavailable for %ds' % int(down))
        # Brisk while an outage is probably brief, relaxed once it clearly is not.
        time.sleep(2.0 if down < 60 else min(2.0 + (down - 60) / 10.0, 30.0))
        if online(force=True):
            waited = time.time() - start
            if on_log:
                on_log('Network is back after %ds — carrying on.' % int(waited))
            return waited
        if time.time() - start - announced > 60:
            announced = time.time() - start
            if on_log:
                on_log('Still waiting for the network (%ds) — %s' % (int(announced), _last['detail']))


def simulated_failure(where='request'):
    """A simulated outage has to break the connection, not just make the check
    lie — otherwise the load succeeds and the wait path is never exercised."""
    if _SIM_UNTIL and time.time() < _SIM_UNTIL:
        return ConnectionError('net::ERR_INTERNET_DISCONNECTED (simulated outage during %s)' % where)
    if _SIM:
        # The clock starts at the first question asked, whichever question it
        # is — otherwise a caller that checks for a failure before ever calling
        # online() starts the window at zero and the outage never happens.
        if not _sim_from[0]:
            _sim_from[0] = time.time()
        if time.time() - _sim_from[0] < _SIM:
            return ConnectionError('net::ERR_INTERNET_DISCONNECTED (simulated outage during %s)' % where)
    return None


def status():
    return dict(_last)
