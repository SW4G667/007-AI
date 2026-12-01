import unittest
from luxes_terminal import run_python, action_intent, extract_python, wants_tool_plan, parse_tool_plan, package_spec, auto_tool_allowed, installation_request, parse_install_plan, github_repository, repository_snapshot, dependency_from_error, github_lookup

class TerminalTests(unittest.TestCase):
    def test_arithmetic_loop(self):
        r=run_python("total = 0\nfor i in range(5):\n    total = total + i\nassert total == 10\nprint(total)")
        self.assertEqual((r["status"],r["output"]),("ok","10"))
    def test_blocked(self):
        for src in ["import os", "print(open('/etc/passwd'))","print((1).__class__)","while True: pass","print('a'*1000000000)","print(2**999999)","if False:\n    import os","print('%99999999s' % 'x')"]:
            self.assertEqual(run_python(src)["status"],"unsupported",src)
    def test_error(self):
        self.assertEqual(run_python("print(1/0)")["status"],"error")
        self.assertEqual(run_python("assert 2 == 3")["status"],"error")
    def test_output(self):
        self.assertEqual(run_python("print(sum(range(5)))")["output"],"10")
class AtlasRoutingTests(unittest.TestCase):
    def test_actions(self):
        self.assertEqual(action_intent("Instale o numpy no Codespaces"),("package","numpy"))
        self.assertEqual(action_intent("pip install pytest"),("package","pytest"))
        self.assertEqual(action_intent("Execute um teste de Python"),("python",""))
        self.assertEqual(action_intent("Mostre o status do meu Codespace"),("diagnostics",""))
        self.assertEqual(action_intent("Instale uma ferramenta não cadastrada"),("unsupported","install"))
        self.assertIsNone(action_intent("Como instalar numpy?"))
        self.assertIsNone(action_intent("Não execute isso"))
        self.assertIsNone(action_intent("Execute um comando shell"))
    def test_connection_and_planner(self):
        for phrase in ("Tem acesso ao Codespace do Github, veja se você tem conexão", "Você está conectado ao Codespaces?", "Confirme a comunicação com o meu computador"):
            self.assertEqual(action_intent(phrase),("diagnostics",""),phrase)
        self.assertIsNone(action_intent("Como funciona a conexão com o Codespace?"))
        self.assertTrue(wants_tool_plan("Veja se consegue testar meu programa"))
        self.assertFalse(wants_tool_plan("Como executar um programa Python?"))
        self.assertEqual(parse_tool_plan('{"action":"python"}'),("python",""))
        self.assertIsNone(parse_tool_plan('{"action":"none"}'))
        with self.assertRaises(ValueError): parse_tool_plan('{"action":"shell"}')
    def test_package_expansion(self):
        self.assertEqual(action_intent("Baixe o pandas no meu Codespace por favor"),("package","pandas"))
        self.assertEqual(action_intent("pip install pendulum==3.0.0"),("package","pendulum==3.0.0"))
        self.assertEqual(action_intent("Instale o pacote Python pyarrow"),("package","pyarrow"))
        self.assertEqual(action_intent("pip install requests --index-url http://example.com"),("unsupported","install"))
        self.assertEqual(action_intent("Instale uma ferramenta não cadastrada"),("unsupported","install"))
        for bad in ("-r","http://example.com","requests; curl","numpy>=1","a b"):
            self.assertIsNone(package_spec(bad))
    def test_runtime_and_automatic_policy(self):
        for request in ("Instale Python", "pip install python", "Instale o pacote Python python", "Baixe o Python no meu Codespace", "Instale Python 3.12"):
            self.assertEqual(action_intent(request),("runtime",""),request)
        self.assertTrue(auto_tool_allowed("runtime",""))
        self.assertTrue(auto_tool_allowed("diagnostics",""))
        self.assertTrue(auto_tool_allowed("package","pandas==2.2.3"))
        self.assertFalse(auto_tool_allowed("package","pandas"))
        self.assertFalse(auto_tool_allowed("package","unknown==1.0"))
        self.assertFalse(auto_tool_allowed("python",""))
    def test_natural_install_requests(self):
        for phrase in ("Atlas, abaixa o pandas aí por favor", "Quero que você baixe e instale pandas no seu computador", "Você consegue baixar o pandas pra mim?", "Faz download do pandas"):
            self.assertEqual(action_intent(phrase),("package","pandas"),phrase)
        self.assertEqual(action_intent("Instala o Node.js no Codespace"),("system","nodejs"))
        self.assertEqual(action_intent("Baixa FFmpeg para mim"),("system","ffmpeg"))
        self.assertEqual(action_intent("Instale OpenCV"),("package","opencv-python-headless"))
        self.assertEqual(action_intent("Instale numpy e pandas"),("unsupported","multiple"))
        self.assertFalse(installation_request("Como instalar pandas?"))
        self.assertFalse(installation_request("Não instale pandas"))
        self.assertTrue(auto_tool_allowed("system","git"))
        self.assertFalse(auto_tool_allowed("system","unknown"))
        self.assertEqual(parse_install_plan('{"name":"pendulum","ecosystem":"pypi"}',"Instale pendulum"),("package","pendulum"))
        self.assertIsNone(parse_install_plan('{"name":"numpy","ecosystem":"pypi"}',"Instale uma ferramenta"))
    def test_public_repository_and_dependency(self):
        self.assertEqual(github_lookup("Baixe psf/requests do GitHub"),("psf/requests",None))
        self.assertEqual(github_lookup("Procure a ferramenta pandas no GitHub"),(None,"pandas"))
        self.assertEqual(github_lookup("Não baixe pandas do GitHub"),(None,None))
        self.assertEqual(github_repository("https://github.com/psf/requests"),"psf/requests")
        self.assertIsNone(github_repository("https://github.com@evil.example/psf/requests"))
        self.assertIsNone(github_repository("https://github.com/psf/requests/issues"))
        self.assertEqual(repository_snapshot("psf/requests@"+"a"*40),("psf/requests","a"*40))
        self.assertIsNone(repository_snapshot("psf/requests@main"))
        self.assertEqual(dependency_from_error("ModuleNotFoundError: No module named 'pandas'","import pandas\nprint(1)"),"pandas")
        self.assertIsNone(dependency_from_error("ModuleNotFoundError: No module named 'pandas'","print(1)"))
    def test_code(self):
        self.assertEqual(extract_python("print(42)"),"print(42)")
        for bad in ("print(","pass","Aqui está: print(42)","\x60\x60\x60python\nprint(42)"):
            with self.assertRaises((ValueError,SyntaxError)): extract_python(bad)

if __name__=="__main__": unittest.main()
