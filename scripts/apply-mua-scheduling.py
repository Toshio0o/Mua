from pathlib import Path
import sys

root = Path(sys.argv[1])
changes = {
    "app.py": [
        ("class AccountPatch(BaseModel):\n", "class AccountPatch(BaseModel):\n    generation_enabled: bool | None = None\n"),
        ('pick_kw = dict(\n                        preferred_id=pref,', 'pick_kw = dict(\n                        generation_only=True,\n                        preferred_id=pref,'),
        ('live = [a for a in self.store.accounts if a.get("enabled", True) and a.get("cookies")]', 'live = [a for a in self.store.accounts if a.get("enabled", True) and a.get("cookies") and a.get("generation_enabled", True) is not False]'),
        ('changes = {"label": req.label, "enabled": req.enabled}', 'changes = {"label": req.label, "enabled": req.enabled, "generation_enabled": req.generation_enabled}'),
        ('acc = store.pick_account(rotate=True)', 'acc = store.pick_account(rotate=True, generation_only=True)'),
    ],
    "store.py": [
        ('"enabled": True, "created_at": now', '"enabled": True, "generation_enabled": True, "created_at": now'),
        ('item["cookie_count"] = len(account.get("cookies", {}))', 'item["cookie_count"] = len(account.get("cookies", {}))\n        item["generation_enabled"] = account.get("generation_enabled", True) is not False'),
        ('record_use: bool = True, kind: str | None = None) -> dict | None:', 'record_use: bool = True, kind: str | None = None, generation_only: bool = False) -> dict | None:'),
        ('live = [a for a in self.accounts if a.get("enabled", True) and a.get("cookies")]', 'live = [a for a in self.accounts if a.get("enabled", True) and a.get("cookies") and (not generation_only or a.get("generation_enabled", True) is not False)]'),
    ],
}
pending = {}
for name, pairs in changes.items():
    text = (root / name).read_text(encoding="utf-8")
    for old, new in pairs:
        if old not in text:
            raise SystemExit(f"上游结构已变化，无法应用调度补丁：{name}")
        text = text.replace(old, new)
    compile(text, name, "exec")
    pending[name] = text
for name, text in pending.items():
    (root / name).write_text(text, encoding="utf-8")
