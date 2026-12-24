from pathlib import Path
import sys

path = Path(sys.argv[1]) / "app.py"
text = path.read_text(encoding="utf-8")
marker = "# Mua runtime scheduler integration"
if marker not in text:
    old = "GEN_LOCK = ConcurrencyLock(limit=CFG.max_concurrency)"
    if text.count(old) != 1:
        raise SystemExit("上游并发锁结构已变化，无法适配")
    text = text.replace(old, '''# Mua runtime scheduler integration
sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "scripts")))
from mua_scheduler import RuntimeScheduler, install as install_mua_scheduler
GEN_LOCK = RuntimeScheduler(CFG.max_concurrency, CFG.data_dir)''')
    text += "\n\ninstall_mua_scheduler(app, auth, GEN_LOCK)\n"
    compile(text, str(path), "exec")
    path.write_text(text, encoding="utf-8")
