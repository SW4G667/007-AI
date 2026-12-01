import os, json, shutil, subprocess, tempfile, time, struct
from pathlib import Path
import httpx
from playwright.sync_api import sync_playwright, expect
BASE="https://luxes-ai-hub.solutionapp.workers.dev"
with httpx.Client(timeout=30,follow_redirects=False) as c:
    h=c.get(BASE+"/health"); h.raise_for_status()
    assert h.json()["version"]=="4.7.0"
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
    expect(page.locator("#connection")).to_have_text("Conectado",timeout=60000)
    expect(page.locator("#settings")).not_to_be_visible(timeout=10000)
    page.reload(wait_until="domcontentloaded")
    expect(page.locator("#connection")).to_have_text("Conectado",timeout=60000)
    print("MOBILE_AUTH_AND_SESSION_RESTORE_OK",flush=True)
    page.locator("#modeTrigger").click()
    page.locator(".pickoption").filter(has_text="Forge").click()
    page.locator("#effortTrigger").click()
    page.locator(".pickoption").filter(has_text="Focus").click()
    page.locator("#prompt").fill("Responda somente com um bloco de código Python Markdown completo, contendo print(42). Use três crases na abertura e no final.")
    page.locator("#send").click()
    page.locator(".assistant .actions").wait_for(state="visible",timeout=240000)
    print("AUTHENTICATED_CODE_GENERATION_OK",flush=True)
    if page.locator(".file button").count():
        with page.expect_download(timeout=15000) as d:
            page.locator(".file button").first.click()
        assert d.value.suggested_filename.endswith(".py")
        print("REAL_PYTHON_FILE_DOWNLOAD_OK",flush=True)
    else:
        print("MODEL_DID_NOT_RETURN_COMPLETE_CODE_FENCE",flush=True)
    if page.locator(".activityList").filter(has_text="Terminal").count():
        print("PYTHON_SYNTAX_CHECK_VISIBLE",flush=True)
    page.goto(BASE+"/agent",wait_until="domcontentloaded")
    expect(page.locator("#atlasHeader")).to_be_visible(timeout=30000)
    expect(page.locator("#connection")).to_have_text("Conectado",timeout=60000)
    expect(page.locator("#modeLabel")).to_contain_text("Atlas")
    page.locator("#atlasChecks").click()
    page.locator("#terminalCode").fill("total = 0\nfor i in range(5):\n    total = total + i\nprint(total)")
    page.locator("#terminalRun").click()
    expect(page.locator("#terminalOutput")).to_contain_text("Concluído",timeout=30000)
    expect(page.locator("#terminalOutput")).to_contain_text("10")
    page.locator("#terminalCode").fill("import os")
    page.locator("#terminalRun").click()
    expect(page.locator("#terminalOutput")).to_contain_text("Não suportado",timeout=30000)
    page.locator("#consolePanel .close").click()
    print("TERMINAL_MOBILE_EXECUTION_AND_BLOCK_OK",flush=True)
    page.locator("#atlasNew").click()
    page.locator("#agentURL").fill("https://example.com/")
    page.locator("#agentConsent").check()
    page.locator("#effortTrigger").click()
    page.locator(".pickoption").filter(has_text="Swift").click()
    page.locator("#prompt").fill("Resuma em uma frase a página pública que eu autorizei.")
    page.locator("#send").click()
    expect(page.locator("#atlasDock")).to_be_visible(timeout=10000)
    print("AUTOMATIC_BROWSER_DOCK_OK",flush=True)
    page.locator(".assistant .actions").wait_for(state="visible",timeout=240000)
    expect(page.locator(".activityList").filter(has_text="Rolagem e leitura realizadas")).to_be_visible()
    expect(page.locator(".agentScreen img")).to_be_visible()
    expect(page.locator(".frameControls")).to_contain_text("Captura 3 de 3")
    page.get_by_role("button",name="Reproduzir ações").click()
    expect(page.locator(".frameControls")).to_contain_text("Captura 1 de 3",timeout=5000)
    expect(page.locator(".frameControls")).to_contain_text("Captura 3 de 3",timeout=5000)
    print("ATLAS_REAL_FRAME_REPLAY_OK",flush=True)
    print("ATLAS_PUBLIC_BROWSER_AND_CAPTURE_OK",flush=True)
    page.locator("#atlasNew").click()
    page.locator("#agentURL").fill("https://example.com/luxes-test-page-does-not-exist-470")
    page.locator("#agentConsent").check()
    page.locator("#prompt").fill("A página pode não existir. Informe se foi possível consultá-la e explique o que pode fazer sem ela.")
    page.locator("#send").click()
    page.locator(".assistant .actions").wait_for(state="visible",timeout=240000)
    expect(page.locator(".resultNotice")).to_contain_text("sem evidência web")
    expect(page.locator(".activityList").filter(has_text="Continuando sem conteúdo externo")).to_be_visible()
    print("ATLAS_CONTINUES_AFTER_UNAVAILABLE_PAGE_OK",flush=True)
    assert not errors, "Browser JavaScript error"
    browser.close()
