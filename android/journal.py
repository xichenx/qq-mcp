"""Prepare a QQ journal on a connected Android device. Never publish."""
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time
import uuid
import xml.etree.ElementTree as ET

HERE = Path(__file__).resolve().parent


def adb(*args):
    return subprocess.check_output(
        [os.environ.get("ADB", "adb"), "-s", os.environ["QZONE_ANDROID_SERIAL"], *args],
        timeout=15, stderr=subprocess.DEVNULL,
    )


def ui():
    raw = adb("exec-out", "uiautomator", "dump", "/dev/tty")
    root = ET.fromstring(raw.split(b"</hierarchy>")[0] + b"</hierarchy>")
    result = []
    for node in root.iter("node"):
        if node.get("package") != "com.tencent.mobileqq":
            continue
        x, y, r, b = map(int, re.findall(r"-?\d+", node.get("bounds")))
        if r > x >= 0 and b > y >= 0:
            result.append((node, str((x+r)//2), str((y+b)//2)))
    if not result:
        raise ValueError("not QQ")
    return result


def find(nodes, key, clickable=False):
    hits = []
    for node, x, y in nodes:
        if clickable and node.get("clickable") != "true":
            continue
        if key in (node.get("text", "").strip(), node.get("content-desc", "").strip(),
                   node.get("resource-id", "").split("/")[-1]):
            hits.append((x, y))
    return hits


def screen(*keys):
    for _ in range(4):
        nodes = ui()
        if all(find(nodes, key) for key in keys):
            return nodes
        time.sleep(0.6)
    raise ValueError("unexpected screen")


def tap(nodes, key, clickable=False):
    if key not in ("写手帐", "空白模板", "文字", "确定", "完成", "公开", "QQ好友可见", "私密", "所有人", "仅自己可见", "QQ好友"):
        raise ValueError("unexpected action")
    hits = find(nodes, key, clickable)
    if len(hits) != 1:
        raise ValueError("ambiguous control")
    adb("shell", "input", "tap", *hits[0])
    time.sleep(0.6)


def visibility_screen(visibility):
    label, choice = {"private": ("仅自己可见", "私密"), "public": ("公开", "所有人"), "friends": ("QQ好友可见", "QQ好友")}[visibility]
    nodes = screen("publish-textarea", "权限", "发表")
    if not find(nodes, label):
        tap(nodes, next(k for k in ("公开", "QQ好友可见", "仅自己可见") if find(nodes, k)), True)
        tap(screen("谁能看见", choice), choice, True)
        tap(screen("谁能看见", "私密"), "完成", True)
    screen("publish-textarea", label, "发表")


def prepare(data):
    serial = os.environ["QZONE_ANDROID_SERIAL"]
    key = hashlib.sha256((serial + "/" + data["taskId"]).encode()).hexdigest()
    folder = Path.home() / ".qq-mcp" / "journals"
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    receipt = folder / key
    if receipt.exists():
        return "already_prepared" if receipt.read_text() == "prepared" else "unknown"
    with tempfile.TemporaryDirectory() as tmp:
        subprocess.run(["sh", str(HERE / "build.sh"), tmp], timeout=35, check=True,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        nodes = screen("写日志", "写手帐")
        receipt.touch(mode=0o600, exist_ok=False)
        tap(nodes, "写手帐")
        tap(screen("选择手帐模版", "空白模板"), "空白模板")
        nodes = screen("editcvs", "文字", "贴纸", "完成")
        if find(nodes, "publish-textarea"):
            raise ValueError("already editing")
        tap(nodes, "文字", True)
        screen("editTextarea", "确定", "取消")
        jar = "/data/local/tmp/qq-journal-" + uuid.uuid4().hex + ".jar"
        try:
            adb("push", str(Path(tmp) / "journal.jar"), jar)
            result = adb("shell", "uiautomator", "runtest", jar, "-c", "JournalInput",
                         "-e", "field", "editTextarea", "-e", "data",
                         base64.b64encode(data["text"].encode()).decode())
            if b"QQ_INPUT_VERIFIED" not in result:
                raise ValueError("input failed")
        finally:
            adb("shell", "rm", "-f", jar)
        nodes = screen("editTextarea", "确定", "取消")
        if not any(n.get("resource-id") == "editTextarea" and n.get("text") == data["text"]
                   for n, _, _ in nodes):
            raise ValueError("text changed")
        tap(nodes, "确定", True)
        nodes = screen("editcvs", "完成")
        if find(nodes, "正在保存"):
            time.sleep(2)
            nodes = screen("editcvs", "完成")
        if find(nodes, "正在保存") or find(nodes, "publish-textarea"):
            raise ValueError("pending")
        tap(nodes, "完成", True)
        visibility_screen(data["visibility"])
        receipt.write_text("prepared")
        return "prepared"


if __name__ == "__main__":
    try:
        state = prepare(json.load(sys.stdin))
    except Exception:
        state = "unknown"
    print(json.dumps({"status": state}))
