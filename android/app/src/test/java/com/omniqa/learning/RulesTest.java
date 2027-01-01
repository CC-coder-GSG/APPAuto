package com.omniqa.learning;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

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

    @Test
    public void alertsOnce() {
        java.util.Map<String, String> now = new java.util.LinkedHashMap<>();
        now.put("gap_1_20270104", "甲");
        now.put("gap_5_20270104", "乙");
        assertEquals(java.util.Arrays.asList("甲", "乙"), Rules.fresh(now, new java.util.HashSet<>()));
        assertEquals(java.util.Collections.singletonList("乙"), Rules.fresh(now, new java.util.HashSet<>(java.util.Arrays.asList("gap_1_20270104", "old"))));
        assertTrue(Rules.fresh(now, now.keySet()).isEmpty());
    }

    @Test
    public void onlyBooksFromOtherApps() {
        for (String ok : new String[] {"a.epub", "测试 之道(1).EPUB "}) assertTrue(ok, Rules.isBook(ok));
        for (String bad : new String[] {null, "", "a.pdf", "a.epub.apk", "epub"}) assertFalse(String.valueOf(bad), Rules.isBook(bad));
    }

    @Test
    public void fileAddress() {
        for (String ok : new String[] {"/learning/content-files/5/download", "/learning/materials/12/download"}) assertTrue(ok, Rules.isFilePath(ok));
        for (String bad : new String[] {null, "", "/learning/content-files/0/download", "/learning/content-files/-1/download", "/learning/content-files/5/preview", "@evil.com/learning/content-files/5/download", "/learning/content-files/5/download?x=1", "/learning/materials/../users/1/download", "https://evil.com/learning/materials/1/download"}) assertFalse(String.valueOf(bad), Rules.isFilePath(bad));
        assertEquals("a_b_.pdf", Rules.fileName(" a/b?.pdf "));
        assertEquals("附件.md", Rules.fileName(".md"));
        assertEquals("附件", Rules.fileName(null));
    }
}
