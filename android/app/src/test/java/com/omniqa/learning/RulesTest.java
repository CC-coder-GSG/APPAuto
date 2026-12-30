package com.omniqa.learning;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

import java.time.OffsetDateTime;
import org.junit.Test;

/** 与 iOS 端 CoreTests 的 testServerAddress、testReminderTime 使用同一组用例。 */
public class RulesTest {
    @Test
    public void serverAddress() {
        assertEquals("https://qa.example.com", ServerCheck.normalize("qa.example.com/mobile?x=1"));
        assertEquals("http://192.168.2.229:8000", ServerCheck.normalize(" 192.168.2.229:8000 "));
        assertEquals("http://h.com", ServerCheck.normalize("http://u:p@h.com/"));
        assertEquals("https://qa.geonest.site", ServerCheck.normalize("HTTPS://QA.geonest.site"));
        for (String bad : new String[] {"", "  ", null, "ftp://a.com", "javascript:alert(1)", "http://", "a b"}) assertNull(String.valueOf(bad), ServerCheck.normalize(bad));
    }

    private static void next(String now, String expected) {
        assertEquals(OffsetDateTime.parse(expected).toInstant().toEpochMilli(), Reminder.next(OffsetDateTime.parse(now).toInstant().toEpochMilli()));
    }

    @Test
    public void reminderTime() {
        next("2026-12-30T07:00:00+08:00", "2026-12-30T09:05:00+08:00");
        next("2026-12-30T10:00:00+08:00", "2026-12-30T12:00:00+08:00");
        next("2026-12-30T19:30:00+08:00", "2026-12-31T09:05:00+08:00");
        next("2026-12-30T23:30:00+08:00", "2026-12-31T09:05:00+08:00");
        next("2026-12-31T22:00:00+08:00", "2027-01-01T09:05:00+08:00");
    }
}
