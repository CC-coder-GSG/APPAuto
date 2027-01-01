package com.omniqa.learning;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;

/** 下载地址和文件名的检查，以及哪些告警还没有提醒过。 */
final class Rules {
    private Rules() {}

    /** 只有学习附件和历史资料的下载地址可以交给系统下载，登录凭据不会发到别处。 */
    static boolean isFilePath(String path) {
        return path != null && path.matches("/learning/(content-files|materials)/[1-9]\\d{0,8}/download");
    }

    /** 告警编号到标题；已经提醒过的不再提醒，解除后又出现的会再提醒。 */
    static List<String> fresh(Map<String, String> now, Set<String> known) {
        List<String> out = new ArrayList<>();
        for (Map.Entry<String, String> x : now.entrySet()) if (!known.contains(x.getKey())) out.add(x.getValue());
        return out;
    }

    /** 从其他应用收到的文件只认 EPUB。 */
    static boolean isBook(String name) { return name != null && name.trim().toLowerCase(java.util.Locale.ROOT).endsWith(".epub"); }

    static String fileName(String name) {
        String safe = name == null ? "" : name.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", "_").trim();
        return safe.isEmpty() || safe.startsWith(".") ? "附件" + safe : safe;
    }
}
