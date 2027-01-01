"""Generate README screenshots, a demo GIF and the social preview from a DEMO=true instance.

    docker run -d --rm --name captain-demo -p 8788:8787 -e DEMO=true ghcr.io/aimansam/captain:latest
    python3 -I scripts/screenshots.py http://localhost:8788 docs

Only the social preview, from the security-score.png already in docs (no demo needed):

    python3 -I scripts/screenshots.py social docs
"""
import base64
import io
import sys
from pathlib import Path

from PIL import Image
from playwright.sync_api import sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:8788"
OUT = Path(sys.argv[2] if len(sys.argv) > 2 else "docs")
OUT.mkdir(parents=True, exist_ok=True)
WEB = Path(__file__).resolve().parent.parent / "web"

W, H = 1280, 860
ROW = ".cgroup .crow"


def nav(page, label):
    page.click(f".rail-nav a[data-tip='{label}']")


def open_group(page, name):
    """Compose projects start collapsed on the Containers page: open one."""
    page.locator(f'.cgroup:has(h2:text-is("{name}")) .cgroup-toggle').click()


def sec(page, tab):
    nav(page, "Security")
    page.click(f".page-tabs a:has-text('{tab}')")


def login(page, stay=False):
    """Sign in: Captain opens on the Dashboard. Unless `stay`, go on to the container list."""
    page.goto(BASE)
    page.fill("#captain-name", "admin")
    page.fill("input[type=password]", "demo")
    page.click("button[type=submit]")
    page.wait_for_selector(".dash-grid")
    page.wait_for_timeout(16000 if stay else 1000)  # live stats and the CPU/memory trend lines fill in
    if not stay:
        nav(page, "Containers")
        page.wait_for_selector(ROW)
        page.wait_for_timeout(2500)


def new_page(browser, scheme, scale=2):
    ctx = browser.new_context(
        viewport={"width": W, "height": H}, color_scheme=scheme, device_scale_factor=scale
    )
    page = ctx.new_page()
    page.on("dialog", lambda d: d.accept())
    return ctx, page


def open_fix(page):
    """Config checks -> Database port -> shop-postgres's fix, in the drawer."""
    sec(page, "Config checks")
    page.wait_for_selector(".check")
    item = page.locator(".check-items li", has_text="shop-postgres")
    if not item.count():
        page.locator(".check-head", has_text="Database port").click()
    item.get_by_role("link", name="Fix").click()
    page.wait_for_selector(".side-drawer .fix .diff")


def security_shots(page):
    sec(page, "Overview")
    page.wait_for_selector(".fix-first li")
    page.wait_for_timeout(500)
    page.screenshot(path=OUT / "security-score.png")

    open_fix(page)
    page.wait_for_timeout(400)
    page.screenshot(path=OUT / "security.png")
    page.keyboard.press("Escape")

    sec(page, "Vulnerabilities")
    page.wait_for_selector(".irow:not(.irow-head)")
    page.mouse.move(1200, 900)
    page.wait_for_timeout(500)
    page.screenshot(path=OUT / "vulnerabilities.png")

    nav(page, "Patch")
    page.wait_for_selector(".patch-top")
    page.mouse.move(1200, 900)
    page.wait_for_timeout(500)
    page.screenshot(path=OUT / "patch.png")

    nav(page, "System")
    page.wait_for_selector(".sys-grid")
    page.mouse.move(1200, 900)
    page.wait_for_timeout(500)
    page.screenshot(path=OUT / "system.png")

    nav(page, "Settings")  # the General tab
    page.wait_for_selector(".settings-live .set-field")
    page.mouse.move(1200, 900)
    page.wait_for_timeout(500)
    page.screenshot(path=OUT / "settings.png")
    page.click(".page-tabs a:has-text('Users')")
    page.wait_for_selector(".users")
    page.mouse.move(1200, 900)
    page.wait_for_timeout(300)
    page.screenshot(path=OUT / "users.png")
    nav(page, "Containers")
    page.wait_for_selector(ROW)


def ports_shot(page):
    nav(page, "Ports")
    page.wait_for_selector(".ports-tbl")
    page.mouse.move(1200, 900)
    page.wait_for_timeout(300)
    page.screenshot(path=OUT / "ports.png")
    nav(page, "Containers")
    page.wait_for_selector(ROW)


def compose_shots(page):
    # The editor's review step: Fix -> Edit in compose -> Review changes, then save it.
    open_fix(page)
    page.locator(".side-drawer .fix").get_by_role("link", name="Edit in compose").first.click()
    page.wait_for_selector(".compose-note.ok")
    page.get_by_role("button", name="Review changes").click()
    page.wait_for_selector("section[aria-label='Review changes']")
    page.locator("section[aria-label='Review changes']").scroll_into_view_if_needed()
    page.evaluate("window.scrollBy(0, 140)")
    page.wait_for_timeout(400)
    page.screenshot(path=OUT / "compose-editor.png")
    page.get_by_role("button", name="Save", exact=True).click()
    page.wait_for_selector(".compose-msg")

    # A new project from a starter template, left unstarted so the dashboard stays as it was.
    nav(page, "Compose")
    page.wait_for_selector(".ptable-c")
    page.get_by_role("link", name="New project", exact=True).click()
    page.wait_for_selector(".side-drawer .compose-new")
    page.fill(".compose-fields input", "uptime")
    page.select_option(".compose-fields select", "uptime-kuma")
    page.get_by_role("button", name="Create", exact=True).click()
    page.wait_for_selector(".side-drawer", state="detached")
    page.wait_for_selector(".compose-msg")
    page.evaluate("window.scrollTo(0, 0)")
    page.wait_for_timeout(500)
    page.screenshot(path=OUT / "compose.png")
    nav(page, "Containers")
    page.wait_for_selector(ROW)


def light_shots(page):
    """The pages the website's front page shows, for its light theme (the dark ones are made above)."""
    sec(page, "Overview")
    page.wait_for_selector(".fix-first li")
    page.mouse.move(1200, 900)
    page.wait_for_timeout(500)
    page.screenshot(path=OUT / "security-score-light.png")
    nav(page, "Patch")
    page.wait_for_selector(".patch-top")
    page.mouse.move(1200, 900)
    page.wait_for_timeout(500)
    page.screenshot(path=OUT / "patch-light.png")
    nav(page, "Compose")
    page.wait_for_selector(".ptable-c")
    page.mouse.move(1200, 900)
    page.wait_for_timeout(500)
    page.screenshot(path=OUT / "compose-light.png")


def static_shots(browser):
    for scheme in ("dark", "light"):
        ctx, page = new_page(browser, scheme)
        login(page, stay=True)
        page.mouse.move(1200, 900)
        page.wait_for_timeout(300)
        page.screenshot(path=OUT / f"dashboard-{scheme}.png")
        nav(page, "Containers")
        page.wait_for_selector(ROW)
        page.wait_for_timeout(2500)
        if scheme == "dark":
            open_group(page, "shop")
            page.mouse.move(1200, 900)
            page.wait_for_timeout(300)
            page.screenshot(path=OUT / "containers.png")
            ports_shot(page)
            security_shots(page)
            page.get_by_role("button", name="Cleanup").click()
            page.wait_for_selector(".modal")
            page.wait_for_timeout(400)
            page.screenshot(path=OUT / "cleanup.png")
            page.keyboard.press("Escape")
            page.locator('.cgroup:has(h2:text-is("shop"))').get_by_role("button", name="Rebuild").click()
            page.wait_for_selector(".modal")
            page.get_by_text("Pull newer images first").click()
            page.get_by_role("button", name="Start rebuild").click()
            page.wait_for_timeout(3600)
            page.screenshot(path=OUT / "rebuild.png")
            page.wait_for_selector("text=Finished", timeout=15000)
            page.keyboard.press("Escape")
            if not page.locator('.crow:has(.name-btn:text-is("shop-api"))').count():
                open_group(page, "shop")
            row = page.locator('.crow:has(.name-btn:text-is("shop-api"))')
            row.hover()
            row.get_by_title("Logs").click()
            page.wait_for_selector(".log-text")
            page.wait_for_timeout(500)
            page.screenshot(path=OUT / "logs.png")
            page.keyboard.press("Escape")
            compose_shots(page)
        else:
            light_shots(page)
        ctx.close()


def demo_gif(browser):
    ctx, page = new_page(browser, "dark", scale=1)
    page.set_viewport_size({"width": 1180, "height": 760})
    login(page, stay=True)
    frames = []

    def snap(ms):
        img = Image.open(io.BytesIO(page.screenshot())).convert("RGB")
        img = img.resize((900, round(900 * img.height / img.width)), Image.LANCZOS)
        frames.append((img, ms))

    # 0. the Dashboard: everything that needs you, in one list
    page.mouse.move(1170, 750)
    page.wait_for_timeout(300)
    snap(2800)

    # 1. the security score, then config checks
    sec(page, "Overview")
    page.wait_for_selector(".fix-first li")
    page.wait_for_timeout(500)
    snap(2600)
    sec(page, "Config checks")
    page.wait_for_selector(".check")
    for head in page.locator(".check-head").all()[:2]:
        head.click()
    page.wait_for_timeout(400)
    snap(2400)

    # 2. vulnerability scan: mid-scan, then the CVE list
    sec(page, "Vulnerabilities")
    page.wait_for_selector(".irow")
    web = page.locator('.irow:has(.img-link:text-is("acme/shop-web:2.4.1"))')
    web.locator(".actions button").last.click()
    page.wait_for_selector(".spinner")
    page.wait_for_timeout(300)
    snap(1500)
    page.wait_for_function("() => !document.querySelector('.spinner')", timeout=15000)
    page.locator('.img-link:text-is("acme/shop-api:2.4.1")').click()
    page.wait_for_selector(".tbl")
    page.wait_for_timeout(300)
    snap(2600)

    # 3. the container list: risk badges, then act
    nav(page, "Containers")
    page.wait_for_selector(ROW)
    open_group(page, "shop")
    page.mouse.move(1170, 750)  # off the rail, so no tooltip shows
    page.wait_for_timeout(1200)
    snap(2200)
    page.locator(".toolbar .seg button:has-text('all')").click()  # keep stopped containers in view
    page.locator('.cgroup:has(h2:text-is("shop")) .cgroup-head .row-menu > button').click()
    page.get_by_role("menuitem", name="Stop all (down)").click()
    page.wait_for_timeout(1200)
    snap(1700)
    page.get_by_role("button", name="Cleanup").click()
    page.wait_for_selector(".modal")
    page.wait_for_timeout(500)
    snap(2600)
    ctx.close()

    pal = [f.convert("P", palette=Image.ADAPTIVE, colors=128) for f, _ in frames]
    pal[0].save(
        OUT / "demo.gif", save_all=True, append_images=pal[1:],
        duration=[ms for _, ms in frames], loop=0, optimize=True,
    )


def data_uri(path, mime):
    return f"data:{mime};base64,{base64.b64encode(path.read_bytes()).decode()}"


def social_preview(browser):
    """1280x640, for link previews: GitHub's repository settings and the website's og:image."""
    shot = data_uri(OUT / "security-score.png", "image/png")
    logo = data_uri(WEB / "public/favicon.svg", "image/svg+xml")
    font = data_uri(WEB / "src/assets/fonts/InterVariable.woff2", "font/woff2")
    html = f"""<html><head><style>
      @font-face {{ font-family: Inter; src: url({font}) format("woff2"); font-weight: 100 900; }}
      body {{ margin: 0; width: 1280px; height: 640px; overflow: hidden; position: relative; color: #e6edf3;
        background: linear-gradient(135deg, #0d1117 0%, #12233f 100%); font-family: Inter, sans-serif; }}
      .text {{ position: absolute; left: 64px; top: 0; width: 530px; height: 640px;
        display: flex; flex-direction: column; justify-content: center; }}
      .brand {{ display: flex; align-items: center; gap: 20px; font-size: 76px; font-weight: 750; letter-spacing: -2.5px; }}
      .brand img {{ width: 84px; height: 84px; }}
      .head {{ font-size: 38px; line-height: 1.2; font-weight: 650; letter-spacing: -.8px; margin-top: 30px; }}
      .sub {{ font-size: 25px; line-height: 1.4; color: #a9bbd3; margin-top: 18px; }}
      .url {{ font-size: 24px; font-weight: 600; color: #60a5fa; margin-top: 32px; }}
      .shot {{ position: absolute; left: 650px; top: 76px; width: 1100px; border-radius: 14px;
        border: 1px solid #2a313c; box-shadow: 0 30px 80px rgba(0, 0, 0, .6); }}
      </style></head><body>
      <div class="text">
        <div class="brand"><img src="{logo}" alt="">Captain</div>
        <div class="head">Secure your Docker containers from one small dashboard</div>
        <div class="sub">See what to fix first, and fix it in the same place. Self-hosted and open source.</div>
        <div class="url">captain.aimansam.my</div>
      </div>
      <img class="shot" src="{shot}" alt="">
      </body></html>"""
    page = browser.new_page(viewport={"width": 1280, "height": 640})
    page.set_content(html)
    page.evaluate("document.fonts.ready")
    if not page.evaluate("[...document.fonts].some((f) => f.status === 'loaded')"):
        raise SystemExit("the Inter font didn't load")
    page.wait_for_timeout(300)
    page.screenshot(path=OUT / "social-preview.png")
    page.close()


with sync_playwright() as p:
    browser = p.chromium.launch()
    if BASE != "social":
        static_shots(browser)
        demo_gif(browser)
    social_preview(browser)
    browser.close()
print("done:", sorted(x.name for x in OUT.iterdir()))
