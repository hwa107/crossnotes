import json, shutil, sys, tempfile, unittest, zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
import validate_plugin as v  # noqa: E402

PAYLOAD = "crossnotes.crosspoint-plugin"


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        shutil.copytree(ROOT / PAYLOAD, self.tmp / PAYLOAD)
        self.m = self.tmp / PAYLOAD / "manifest.json"

    def tearDown(self):
        shutil.rmtree(self.tmp)

    def edit(self, **kw):
        d = json.loads(self.m.read_text())
        d.update(kw)
        self.m.write_text(json.dumps(d))

    def fails(self, text=""):
        with self.assertRaisesRegex(v.ValidationError, text):
            v.validate(self.tmp)


class Tests(Base):
    def test_real_repo_valid(self):
        v.validate(ROOT, "v1.1.1")

    def test_tag_mismatch(self):
        with self.assertRaises(v.ValidationError):
            v.validate(self.tmp, "v9.9.9")

    def test_bad_version(self):
        self.edit(version="1.0"); self.fails("MAJOR")

    def test_name_mismatch(self):
        self.edit(name="other"); self.fails("directory stem")

    def test_traversal(self):
        self.edit(files=["manifest.json", "plugin.js", "../x"]); self.fails("unsafe")

    def test_missing_file(self):
        (self.tmp / PAYLOAD / "plugin.js").unlink(); self.fails("missing")

    def test_undeclared_file(self):
        (self.tmp / PAYLOAD / "extra.txt").write_text("x"); self.fails("undeclared")

    def test_token_forbidden(self):
        (self.tmp / PAYLOAD / "token.json").write_text("{}")
        self.edit(files=json.loads(self.m.read_text())["files"] + ["token.json"]); self.fails("forbidden")

    def test_two_payloads(self):
        shutil.copytree(self.tmp / PAYLOAD, self.tmp / "b.crosspoint-plugin"); self.fails("exactly one")

    def test_readme_rules(self):
        readme = self.tmp / PAYLOAD / "README.md"
        readme.write_text("caf\u00e9"); self.fails("ASCII")
        readme.write_text("# Title"); self.fails("ASCII")
        readme.write_text("x" * 2049); self.fails("2 KiB")

    def test_package(self):
        payload, m = v.validate(ROOT)
        z = v.package(payload, m, self.tmp / "dist")
        self.assertEqual(z.name, "crossnotes-1.1.1.crosspoint-plugin.zip")
        with zipfile.ZipFile(z) as zf:
            self.assertEqual(sorted(zf.namelist()), sorted(f"{PAYLOAD}/{f}" for f in m["files"]))
        with self.assertRaises(v.ValidationError):
            v.package(payload, m, self.tmp / "dist")


if __name__ == "__main__":
    unittest.main()
