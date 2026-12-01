import runner
import subprocess

def main():
    subprocess.run(["docker","pull",runner.BASE_IMAGE],check=True)
    for package,system in (("requests==2.32.5",False),("jq",True)):
        stages=[]
        status,output=runner.install_package(package,stages.append,system_tool=system)
        print(status,output,stages,flush=True)
        assert status=="ok",output
        assert "prepare" in stages and "download" in stages and "verify" in stages
    assert "requests" in runner.INSTALLED and "jq" in runner.INSTALLED_SYSTEM
    result=subprocess.run(["docker","run","--rm","--network","none",runner.IMAGE,"jq","--version"],capture_output=True,text=True,check=True,timeout=15)
    assert result.stdout.startswith("jq-")
    print("REAL_DOCKER_PYPI_AND_DEBIAN_OK",flush=True)

if __name__=="__main__": main()
