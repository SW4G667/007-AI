import os, shutil, tempfile, subprocess
from pathlib import Path
import httpx
from playwright.sync_api import sync_playwright, expect
BASE="https://luxes-ai-hub.solutionapp.workers.dev"
with httpx.Client(timeout=35) as c:
    assert c.get(BASE+"/health").json()["version"]=="5.3.0"
    with tempfile.TemporaryDirectory() as tmp:
        f=Path(tmp)/"app.js";f.write_bytes(c.get(BASE+"/app.js").content)
        subprocess.run(["node","--check",str(f)],check=True)
    print("PUBLIC_HEALTH_AND_JS_OK",flush=True)
with sync_playwright() as p:
    b=p.chromium.launch(executable_path=shutil.which("google-chrome"),headless=True,args=["--no-sandbox"])
    page=b.new_page(viewport={"width":393,"height":852},is_mobile=True,has_touch=True,device_scale_factor=1)
    errors=[]
    page.on("pageerror",lambda e:errors.append(str(e)[:150]))
    page.goto(BASE+"/agent",wait_until="domcontentloaded")
    page.locator("#connectTop").click()
    page.locator("#token").fill(os.environ["AGENT_CONTROL_TOKEN"])
    page.locator("#cpu").check()
    page.locator("#connect").click()
    expect(page.locator("#connection")).to_have_text("Conectado",timeout=60000)
    expect(page.locator("#settings")).not_to_be_visible()
    page.locator("#effortTrigger").click()
    page.locator(".pickoption").filter(has_text="Swift").click()
    page.locator("#prompt").fill("Analise http://example.com/ e mostre o conteúdo verificado.")
    page.locator("#send").click()
    expect(page.locator("#atlasDock")).to_be_visible()
    expect(page.locator("#dockAddress")).to_be_visible(timeout=35000)
    page.locator(".assistant .actions").wait_for(state="visible",timeout=150000)
    expect(page.locator("#dockImg")).to_be_visible()
    expect(page.locator("#dockAddressText")).to_contain_text("https://example.com/")
    expect(page.locator(".sourceList a").first).to_have_attribute("href","https://example.com/")
    expect(page.locator(".mdBody h2").first).to_have_text("Relatório de leitura pública")
    expect(page.locator(".mdBody blockquote").first).to_be_visible()
    expect(page.locator(".graphTrace")).to_contain_text("Verificação de fontes")
    print("MOBILE_REAL_BROWSER_AND_MARKDOWN_OK",flush=True)
    page.locator("#dockRun").click()
    expect(page.locator("#consolePanel")).to_be_visible()
    page.locator('[data-remote-tool="node-version"]').click()
    expect(page.locator("#toolState")).to_have_text("Concluído",timeout=35000)
    expect(page.locator("#toolOutput")).to_contain_text("v24.")
    page.locator("#consolePanel .close").click()
    print("ENZONIC_TERMINAL_REGRESSION_OK",flush=True)
    assert not errors,"Browser JS error"
    b.close()
