import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
import xml.etree.ElementTree as ET

import journal


def node(label, field=""):
    return (ET.Element("node", {"text": label, "resource-id": field, "clickable": "true"}), "1", "2")


class JournalTest(unittest.TestCase):
    def test_private_flow(self):
        screens = [
            ["写日志", "写手帐"], ["选择手帐模版", "空白模板"], ["editcvs", "文字", "贴纸", "完成"],
            ["editTextarea", "确定", "取消"], [node("测试", "editTextarea"), "确定", "取消"],
            ["editcvs", "完成"], ["publish-textarea", "权限", "发表", "公开"],
            ["谁能看见", "私密"], ["谁能看见", "私密", "完成"], ["publish-textarea", "仅自己可见", "发表"]
        ]
        pages = [[node(n) if isinstance(n, str) else n for n in page] for page in screens]
        data = {"taskId": "one", "visibility": "private", "text": "测试"}
        with tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ, QZONE_ANDROID_SERIAL="test"), \
                patch.object(Path, "home", return_value=Path(tmp)), patch.object(journal, "ui", side_effect=pages), \
                patch.object(journal.time, "sleep"), patch.object(journal.subprocess, "run"), \
                patch.object(journal, "adb", return_value=b"QQ_INPUT_VERIFIED"), \
                patch.object(journal, "tap", wraps=journal.tap) as tap:
            self.assertEqual(journal.prepare(data), "prepared")
            self.assertEqual(journal.prepare(data), "already_prepared")
            self.assertEqual([c.args[1] for c in tap.call_args_list],
                             ["写手帐", "空白模板", "文字", "确定", "完成", "公开", "私密", "完成"])

    def test_wrong_visibility_and_publish_are_blocked(self):
        with patch.object(journal, "ui", return_value=[node("publish-textarea"), node("权限"), node("发表"), node("公开")]), \
                patch.object(journal.time, "sleep"), patch.object(journal, "adb"):
            with self.assertRaises(ValueError):
                journal.visibility_screen("private")
            with self.assertRaises(ValueError):
                journal.tap([node("发表")], "发表")


if __name__ == "__main__":
    unittest.main()
