package com.omniqa.learning;

/** 页面传进来的下载地址和文件名的检查。 */
final class Rules {
    private Rules() {}

    /** 只有学习附件和历史资料的下载地址可以交给系统下载，登录凭据不会发到别处。 */
    static boolean isFilePath(String path) {
        return path != null && path.matches("/learning/(content-files|materials)/[1-9]\\d{0,8}/download");
    }

    static String fileName(String name) {
        String safe = name == null ? "" : name.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", "_").trim();
        return safe.isEmpty() || safe.startsWith(".") ? "附件" + safe : safe;
    }
}
