import unittest
from luxes_terminal import run_python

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
if __name__=="__main__": unittest.main()
