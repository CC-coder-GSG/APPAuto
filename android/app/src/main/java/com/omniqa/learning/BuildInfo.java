package com.omniqa.learning;

import android.content.Context;

final class BuildInfo {
    private BuildInfo() {}

    static String version(Context context) {
        try { return context.getPackageManager().getPackageInfo(context.getPackageName(), 0).versionName; }
        catch (Exception error) { return ""; }
    }
}
