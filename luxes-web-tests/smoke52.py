import os, shutil, time, tempfile, subprocess
from pathlib import Path
import httpx
from playwright.sync_api import sync_playwright, expect
BASE="https://luxes-ai-hub.solutionapp.workers.dev"
with httpx.Client(timeout=80,headers={"Origin":BASE}) as c:
    assert c.get(BASE+"/health").json()["version"]=="5.2.0"
    with tempfile.TemporaryDirectory() as tmp:
        f=Path(tmp)/"app.js"
        r=c.get(BASE+"/app.js");r.raise_for_status();f.write_bytes(r.content)
        subprocess.run(["node","--check",str(f)],check=True)
    r=c.post(BASE+"/api",headers={"X-Agent-Token":os.environ["AGENT_CONTROL_TOKEN"]},json={"op":"connect","cpu":True});r.raise_for_status()
    r=c.post(BASE+"/api",json={"op":"runtime_status"});r.raise_for_status()
    assert r.json()["version"]=="5.2.0" and r.json()["engine"]=="langgraph"
    r=c.post(BASE+"/api",json={"op":"remote_tool","tool":"node-version"});r.raise_for_status()
    assert r.json()["status"]=="ok" and r.json()["output"].strip().startswith("v")
    print("REMOTE_TOOL_RELAY_OK",r.json()["output"].strip(),flush=True)
    r=c.post(BASE+"/api",json={"op":"remote_tool","tool":"python-check","code":"print(42)"});r.raise_for_status()
    assert r.json()["status"]=="ok",r.json().get("status")
    print("REMOTE_PYTHON_CHECK_OK",flush=True)
    r=c.post(BASE+"/api",json={"op":"remote_tool","tool":"typescript-install"});r.raise_for_status()
    v=r.json()
    print("REMOTE_TEMPORARY_PACKAGE_INSTALL",v.get("status"),"exit",v.get("code"),flush=True)
    print("PUBLIC_HEALTH_AND_JS_OK",flush=True)
with sync_playwright() as p:
    b=p.chromium.launch(executable_path=shutil.which("google-chrome"),headless=True,args=["--no-sandbox"])
    page=b.new_page(viewport={"width":393,"height":852},is_mobile=True,has_touch=True,device_scale_factor=1)
    errors=[]
    page.on("pageerror",lambda e:errors.append(str(e)[:150]))
    page.goto(BASE+"/agent",wait_until="domcontentloaded",timeout=45000)
    page.locator("#connectTop").click()
    page.locator("#token").fill(os.environ["AGENT_CONTROL_TOKEN"])
    page.locator("#cpu").check()
    page.locator("#connect").click()
    expect(page.locator("#connection")).to_have_text("Conectado",timeout=60000)
    expect(page.locator("#settings")).not_to_be_visible()
    expect(page.locator("#dockRun")).to_be_visible()
    page.locator("#modeTrigger").click()
    expect(page.locator(".pickoption .lxicon").first).to_be_visible()
    page.locator(".pickoption").filter(has_text="Atlas").click()
    page.locator("#effortTrigger").click()
    page.locator(".pickoption").filter(has_text="Swift").click()
    page.locator("#dockRun").click()
    expect(page.locator("#consolePanel")).to_be_visible()
    page.locator('[data-remote-tool="node-version"]').click()
    expect(page.locator("#toolState")).to_have_text("Concluído",timeout=35000)
    expect(page.locator("#toolOutput")).to_contain_text("v24.")
    page.locator("#consolePanel .close").click()
    print("MOBILE_ICONS_AND_REAL_TERMINAL_UI_OK",flush=True)
    page.locator("#prompt").fill("Verifique a versão do Node.js.")
    start=time.monotonic()
    page.locator("#send").click()
    expect(page.locator("#atlasDock")).to_be_visible()
    page.locator(".assistant .actions").wait_for(state="visible",timeout=210000)
    expect(page.locator(".terminalEvent")).to_contain_text("Enzonic")
    expect(page.locator(".terminalEvent")).to_contain_text("v24.")
    expect(page.locator(".graphTrace")).to_contain_text("Ferramenta Enzonic")
    expect(page.locator("#dockTerminal")).to_be_visible()
    print("LANGGRAPH_ENZONIC_END_TO_END_OK","elapsed",round(time.monotonic()-start,1),flush=True)
    assert not errors,"Browser JS error"
    b.close()
