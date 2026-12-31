"""Build the GitHub Pages site into build/site.

Reads the text from site/text/en.json, the latest release from GitHub (for the
download link and version), and the screenshots from docs/images.
"""

import json
import os
import shutil
import urllib.request
from html import escape
from pathlib import Path
from string import Template

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
REPO = "https://github.com/Comptech-Admin/mstream-desktop"
SITE = "https://comptech-admin.github.io/mstream-desktop/"
API = "https://api.github.com/repos/Comptech-Admin/mstream-desktop/releases/latest"


def latest_release():
    version, setup, zip_url, size = "0.2.0", f"{REPO}/releases/latest", None, "2.8"
    linux_deb = linux_appimage = checksums = f"{REPO}/releases/latest"
    try:
        headers = {"Accept": "application/vnd.github+json", "User-Agent": "mstream-desktop-site"}
        token = os.environ.get("GITHUB_TOKEN")
        if token:
            headers["Authorization"] = f"Bearer {token}"
        request = urllib.request.Request(API, headers=headers)
        with urllib.request.urlopen(request, timeout=20) as response:
            data = json.load(response)
        version = data["tag_name"].lstrip("v")
        for asset in data.get("assets", []):
            name = asset["name"]
            if name.endswith("-setup.exe"):
                setup = asset["browser_download_url"]
                size = f"{asset['size'] / 1048576:.1f}"
            elif name.endswith(".zip"):
                zip_url = asset["browser_download_url"]
            elif name.endswith(".deb"):
                linux_deb = asset["browser_download_url"]
            elif name.endswith(".AppImage"):
                linux_appimage = asset["browser_download_url"]
            elif name == "SHA256SUMS.txt":
                checksums = asset["browser_download_url"]
    except Exception as error:  # The page still builds if GitHub is slow.
        print(f"release lookup failed: {error}")
    return version, setup, zip_url, size, linux_deb, linux_appimage, checksums


def fill(value, values):
    if isinstance(value, str):
        return Template(value).substitute(values)
    if isinstance(value, (list, tuple)):
        return [fill(item, values) for item in value]
    return value


def page(text, version, setup, zip_url, size, linux_deb, linux_appimage, checksums):
    app = {
        "@context": "https://schema.org",
        "@type": "SoftwareApplication",
        "name": "mStream Desktop",
        "description": text["description"],
        "url": SITE,
        "image": f"{SITE}social-preview.png",
        "screenshot": f"{SITE}library.png",
        "applicationCategory": "MultimediaApplication",
        "operatingSystem": "Windows 10, Windows 11, Linux (preview)",
        "softwareVersion": version,
        "downloadUrl": setup,
        "license": f"{REPO}/blob/main/LICENSE",
        "offers": {"@type": "Offer", "price": "0", "priceCurrency": "USD"},
    }
    values = {
        "site": SITE,
        "repo": REPO,
        "setup": setup,
        "zip": zip_url or setup,
        "linux_deb": linux_deb,
        "linux_appimage": linux_appimage,
        "checksums": checksums,
        "release": version,
        "size": size,
        "app": json.dumps(app, ensure_ascii=False).replace("<", "\\u003c"),
    }
    for key, value in text.items():
        values[key] = fill(value, values)
    values["steps"] = "".join(f"<li>{step}</li>" for step in values["steps"])
    values["features"] = "".join(
        f"<div><dt>{title}</dt><dd>{body}</dd></div>" for title, body in values["features"]
    )
    values["shots"] = "".join(
        f'<figure><img src="{escape(file)}" width="1240" height="850" loading="lazy" '
        f'alt="{escape(title)} screen"><figcaption><b>{escape(title)}</b> {escape(body)}</figcaption></figure>'
        for file, title, body in values["screens"]
    )
    values["questions"] = "".join(
        f"<details><summary>{question}</summary><p>{answer}</p></details>"
        for question, answer in values["questions"]
    )
    template = Template((HERE / "page.html").read_text("utf-8"))
    return template.substitute(values)


def build(out):
    shutil.rmtree(out, ignore_errors=True)
    out.mkdir(parents=True)
    version, setup, zip_url, size, linux_deb, linux_appimage, checksums = latest_release()
    text = json.loads((HERE / "text" / "en.json").read_text("utf-8"))
    (out / "index.html").write_text(
        page(text, version, setup, zip_url, size, linux_deb, linux_appimage, checksums), "utf-8"
    )
    for file in (
        HERE / "style.css",
        HERE / "icon.svg",
        ROOT / "docs" / "images" / "social-preview.png",
        ROOT / "docs" / "images" / "library.png",
        ROOT / "src" / "brand" / "fonts" / "web" / "figtree-latin-wght-normal.woff2",
        ROOT / "src" / "brand" / "fonts" / "OFL.txt",
    ):
        shutil.copy(file, out)
    for file, _, _ in text["screens"]:
        shutil.copy(ROOT / "docs" / "images" / file, out)
    (out / "robots.txt").write_text(f"User-agent: *\nAllow: /\nSitemap: {SITE}sitemap.xml\n", "utf-8")
    (out / "sitemap.xml").write_text(
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
        f"<url><loc>{SITE}</loc></url>\n</urlset>\n",
        "utf-8",
    )


if __name__ == "__main__":
    build(ROOT / "build" / "site")
    print("Built build/site")
