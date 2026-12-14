import android.os.Bundle;
import android.util.Base64;
import android.view.accessibility.AccessibilityNodeInfo;
import com.android.uiautomator.core.UiObject;
import com.android.uiautomator.core.UiSelector;
import com.android.uiautomator.testrunner.UiAutomatorTestCase;
import java.nio.charset.StandardCharsets;

// Legacy Android SDK UI Automator runner. No APK or keyboard installation.
public class JournalInput extends UiAutomatorTestCase {
    private static final String QQ = "com.tencent.mobileqq";

    static final class Entry extends UiObject {
        Entry(String field) {
            super(new UiSelector().packageName(QQ).className("android.widget.EditText").resourceId(field));
        }
        AccessibilityNodeInfo current() { return findAccessibilityNodeInfo(2000); }
    }

    public void testFill() {
        String field = getParams().getString("field");
        assertEquals("editTextarea", field);
        String text = new String(Base64.decode(getParams().getString("data"), Base64.DEFAULT), StandardCharsets.UTF_8);
        Entry entry = new Entry(field);
        AccessibilityNodeInfo node = entry.current();
        assertNotNull(node);
        assertTrue(node.isEditable() && node.isVisibleToUser() && !node.isPassword());
        assertTrue(node.getText() == null || node.getText().length() == 0 || node.isShowingHintText());
        Bundle args = new Bundle();
        args.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text);
        assertTrue(node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args));
        sleep(450);
        assertTrue(text.equals(String.valueOf(entry.current().getText())));
        System.out.println("QQ_INPUT_VERIFIED");
    }
}
