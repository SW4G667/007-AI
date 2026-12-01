import os, json, shutil, subprocess, tempfile, time, struct
from pathlib import Path
import httpx
from playwright.sync_api import sync_playwright
BASE="https://luxes-ai-hub.solutionapp.workers.dev"
with httpx.Client(timeout=30,follow_redirects=False) as c:
    h=c.get(BASE+"/health"); h.raise_for_status()
    assert h.json()["version"]=="4.4.0"
    m=c.get(BASE+"/manifest.webmanifest"); m.raise_for_status()
    assert m.json()["display"]=="standalone"
    for size in (192,512):
        r=c.get(BASE+f"/icon-{size}.png"); r.raise_for_status()
        assert r.content[:8]==b"\x89PNG\r\n\x1a\n"
        assert struct.unpack(">II",r.content[16:24])==(size,size)
    for name in ("app.js","sw.js"):
        r=c.get(BASE+"/"+name);r.raise_for_status()
        with tempfile.TemporaryDirectory() as temp:
            path=Path(temp)/name;path.write_bytes(r.content)
            subprocess.run(["node","--check",str(path)],check=True)
    print("PUBLIC_HEALTH_MANIFEST_ICONS_AND_JS_OK",flush=True)
with sync_playwright() as p:
    browser=p.chromium.launch(executable_path=shutil.which("google-chrome"),headless=True,args=["--no-sandbox"])
    page=browser.new_page(viewport={"width":393,"height":852},is_mobile=True,has_touch=True,device_scale_factor=1)
    errors=[]
    page.on("pageerror",lambda e:errors.append(str(e)[:150]))
    page.goto(BASE,wait_until="domcontentloaded",timeout=45000)
    page.locator("#prompt").wait_for(state="visible")
    page.locator("#connectTop").click()
    page.locator("#token").fill(os.environ["AGENT_CONTROL_TOKEN"])
    page.locator("#cpu").check()
    page.locator("#connect").click()
    page.wait_for_function("document.querySelector('#connection').textContent==='Conectado'",timeout=60000)
    page.wait_for_function("!document.querySelector('#settings').open",timeout=10000)
    page.reload(wait_until="domcontentloaded")
    page.wait_for_function("document.querySelector('#connection').textContent==='Conectado'",timeout=60000)
    print("MOBILE_AUTH_AND_SESSION_RESTORE_OK",flush=True)
    page.locator("#mode").select_option("code")
    page.locator("#effort").select_option("balanced")
    page.locator("#prompt").fill("Responda somente com um bloco de código Python Markdown completo, contendo print(42). Use três crases na abertura e no final.")
    page.locator("#send").click()
    page.wait_for_function("document.querySelector('.activity') !== null || document.querySelector('.assistant .actions') !== null",timeout=30000)
    page.wait_for_function("document.querySelector('.assistant .actions') !== null || (!document.querySelector('.activity') && document.querySelector('.assistant .body') !== null)",timeout=240000)
    assert page.locator(".assistant .actions").count()>0,"Inference did not complete"
    print("AUTHENTICATED_CODE_GENERATION_OK",flush=True)
    if page.locator(".file button").count():
        with page.expect_download(timeout=15000) as d:
            page.locator(".file button").first.click()
        assert d.value.suggested_filename.endswith(".py")
        print("REAL_PYTHON_FILE_DOWNLOAD_OK",flush=True)
    else:
        print("MODEL_DID_NOT_RETURN_COMPLETE_CODE_FENCE",flush=True)
    assert not errors, "Browser JavaScript error"
    browser.close()
