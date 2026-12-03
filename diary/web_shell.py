"""Build the startup document and worker from one trusted source snapshot."""
import json
import re
from base64 import b64encode
from dataclasses import dataclass
from functools import lru_cache
from hashlib import sha256

from django.conf import settings
from django.template import engines

from .middleware import PERMISSIONS_POLICY, content_security_policy


SCRIPT_FILES = ('store.js', 'sync.js', 'images.js', 'gallery.js', 'clubs.js', 'site-admin.js', 'app.js')
STYLE_FILES = ('app.css', 'gallery.css', 'clubs.css', 'site-admin.css')
CSS_URL = re.compile(r"""\burl\(\s*(["']?)(.*?)\1\s*\)""", re.IGNORECASE | re.DOTALL)


@dataclass(frozen=True)
class WebBundle:
    html: str
    html_headers: dict[str, str]
    worker: str


def _inline_source(path, tag):
    source = path.read_text(encoding='utf-8-sig')
    if re.search(rf'</{tag}(?:\s|/|>|$)', source, re.IGNORECASE):
        raise ValueError(f'{path.name} contains an HTML closing tag for {tag}')
    if tag == 'style':
        relative_url = any(
            not match.group(2).strip().startswith(('/', '#', 'data:'))
            for match in CSS_URL.finditer(source)
        )
        if relative_url or re.search(r'@import\b', source, re.IGNORECASE):
            raise ValueError(f'{path.name} contains a stylesheet reference that cannot be inlined safely')
    return source


@lru_cache(maxsize=1)
def _build_bundle(base, _source_stamps):
    assets = base / 'assets'
    scripts = [_inline_source(assets / name, 'script') for name in SCRIPT_FILES]
    stylesheets = [_inline_source(assets / name, 'style') for name in STYLE_FILES]
    template = engines['django'].from_string((base / 'templates/index.html').read_text(encoding='utf-8'))
    html = template.render({'scripts': scripts, 'stylesheets': stylesheets})
    hashes = [b64encode(sha256(source.encode('utf-8')).digest()).decode('ascii') for source in scripts]
    script_sources = ' '.join(["'self'", *(f"'sha256-{digest}'" for digest in hashes)])
    headers = {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-cache',
        'Content-Security-Policy': content_security_policy(script_sources),
        'Permissions-Policy': PERMISSIONS_POLICY,
        'Referrer-Policy': settings.SECURE_REFERRER_POLICY,
        'Cross-Origin-Opener-Policy': settings.SECURE_CROSS_ORIGIN_OPENER_POLICY,
        'X-Frame-Options': settings.X_FRAME_OPTIONS,
        'X-Content-Type-Options': 'nosniff',
    }
    # Keep the start page and the code for background synchronization in the worker itself.
    worker = '\n;\n'.join([
        *scripts[:2],
        'const APP_SHELL = ' + json.dumps(html, ensure_ascii=False) + ';',
        'const APP_SHELL_HEADERS = ' + json.dumps(headers) + ';',
        (assets / 'sw.js').read_text(encoding='utf-8-sig'),
    ])
    return WebBundle(html, headers, worker)


def get_web_bundle():
    base = settings.BASE_DIR
    assets = base / 'assets'
    paths = [base / 'templates/index.html', *(assets / name for name in (*SCRIPT_FILES, *STYLE_FILES, 'sw.js'))]
    stamps = tuple(path.stat().st_mtime_ns for path in paths)
    return _build_bundle(base, stamps)
