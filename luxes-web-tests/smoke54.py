import os, time, shutil, tempfile, subprocess, uuid
from pathlib import Path
import httpx
from playwright.sync_api import sync_playwright, expect
BASE="https://luxes-ai-hub.solutionapp.workers.dev"
with httpx.Client(timeout=80,headers={"Origin":BASE}) as c:
    assert c.get(BASE+"/health").json()["version"]=="5.4.1"
    with tempfile.TemporaryDirectory() as tmp:
        f=Path(tmp)/"app.js";r=c.get(BASE+"/app.js");r.raise_for_status();f.write_bytes(r.content)
        subprocess.run(["node","--check",str(f)],check=True)
    r=c.post(BASE+"/api",headers={"X-Agent-Token":os.environ["AGENT_CONTROL_TOKEN"]},json={"op":"connect","cpu":True})
    r.raise_for_status()
    r=c.post(BASE+"/api",json={"op":"runtime_status"});r.raise_for_status()
    assert r.json()["version"]=="5.4.1"
    print("PUBLIC_AND_BACKEND_VERSION_OK",flush=True)
    r=c.post(BASE+"/api",json={"op":"remote_tool","tool":"node-version"});r.raise_for_status()
    assert r.json()["status"]=="ok",r.json().get("status")
    print("DIRECT_ENZONIC_RELAY_OK",flush=True)
    r=c.post(BASE+"/api",json={"op":"remote_tool","tool":"python-version"});r.raise_for_status()
    assert r.json()["status"]=="ok" and r.json()["output"].startswith("Python 3.")
    print("REAL_ENZONIC_PYTHON",r.json()["output"].strip(),flush=True)
    r=c.post(BASE+"/api",json={"op":"remote_tool","tool":"python-check","code":"print(sum(range(5)))"});r.raise_for_status()
    assert r.json()["status"]=="ok" and r.json()["code"]==0
    print("REMOTE_PYTHON_SYNTAX_CHECK_OK",flush=True)
with sync_playwright() as p:
    b=p.chromium.launch(executable_path=shutil.which("google-chrome"),headless=True,args=["--no-sandbox"])
    page=b.new_page(viewport={"width":393,"height":852},is_mobile=True,has_touch=True)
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
    page.locator("#prompt").fill("Verifique a versão do Python.")
    start=time.monotonic()
    page.locator("#send").click()
    page.locator(".assistant .actions").wait_for(state="visible",timeout=100000)
    expect(page.locator(".terminalEvent")).to_contain_text("Python 3.")
    expect(page.locator(".graphTrace")).to_contain_text("Resultado verificado")
    expect(page.locator("#dockTerminal")).to_be_visible()
    print("DIRECT_TOOL_WITHOUT_GENERATION_OK",round(time.monotonic()-start,1),flush=True)
    page.locator("#prompt").fill("Execute este código Python:\n```python\nprint(sum(range(5)))\n```")
    page.locator("#send").click()
    expect(page.locator(".terminalEvent").last).to_contain_text("10",timeout=60000)
    expect(page.locator(".terminalEvent").last).to_contain_text("007")
    print("RESTRICTED_PYTHON_EXECUTION_UI_OK",flush=True)
    page.locator("#prompt").fill("Faça login na Replit.")
    page.locator("#send").click()
    expect(page.locator(".handoffCard")).to_be_visible(timeout=60000)
    expect(page.locator(".handoffCard")).to_contain_text("https://replit.com/login")
    print("LOGIN_INTERVENTION_UI_OK",flush=True)
    # Do not authenticate to any third-party account or change existing shared browser state.
    assert not errors,"Browser JavaScript error"
    b.close()
