package com.omniqa.learning;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Calendar;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TimeZone;

/**
 * 每日文章提醒，与 iOS 端规则一致：9 点发布，9:05 起每两小时看一次，有当天没读的文章就在本机通知，每天最多一次。
 * 管理员还会收到需要处理的告警，例如某个板块快到推送时间却没有文章；同一件事只通知一次。
 * 时间由系统安排，不保证准点；被系统“强行停止”后不再检查，下次打开 App 恢复。
 */
public class Reminder extends JobService {
    private static final int JOB = 905;
    private static final String CHANNEL = "daily", ON = "reminder_on", TOKEN = "reminder_token", LAST = "reminder_day", ALERTS = "reminder_alerts";

    private static SharedPreferences prefs(Context c) { return c.getSharedPreferences(MainActivity.PREFS, MODE_PRIVATE); }

    static boolean isOn(Context c) { return prefs(c).getBoolean(ON, false); }

    static boolean turnOn(Context c, String token) {
        NotificationManager m = (NotificationManager) c.getSystemService(NOTIFICATION_SERVICE);
        if (!m.areNotificationsEnabled()) return false;
        prefs(c).edit().putBoolean(ON, true).putString(TOKEN, token).apply();
        schedule(c);
        return true;
    }

    static void turnOff(Context c) {
        prefs(c).edit().remove(ON).remove(TOKEN).remove(ALERTS).apply();
        ((JobScheduler) c.getSystemService(JOB_SCHEDULER_SERVICE)).cancel(JOB);
    }

    /** 只在打开提醒时保存登录凭据，存在应用私有目录；退出登录时清掉。 */
    static void setToken(Context c, String token) {
        if (!isOn(c)) return;
        if (token == null || token.isEmpty()) prefs(c).edit().remove(TOKEN).remove(ALERTS).apply();
        else { prefs(c).edit().putString(TOKEN, token).apply(); schedule(c); }
    }

    static void schedule(Context c) {
        if (!isOn(c)) return;
        long now = System.currentTimeMillis();
        ((JobScheduler) c.getSystemService(JOB_SCHEDULER_SERVICE)).schedule(new JobInfo.Builder(JOB, new ComponentName(c, Reminder.class))
            .setMinimumLatency(next(now) - now).setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).setPersisted(true).build());
    }

    /** 下一次检查的时间（北京时间）：今天 9:05 之前等到 9:05，之后每两小时一次，21 点后等第二天。 */
    static long next(long now) {
        Calendar first = Calendar.getInstance(TimeZone.getTimeZone("Asia/Shanghai"));
        first.setTimeInMillis(now);
        first.set(Calendar.HOUR_OF_DAY, 9);
        first.set(Calendar.MINUTE, 5);
        first.set(Calendar.SECOND, 0);
        first.set(Calendar.MILLISECOND, 0);
        if (now < first.getTimeInMillis()) return first.getTimeInMillis();
        Calendar later = Calendar.getInstance(first.getTimeZone());
        later.setTimeInMillis(now + 2 * 3600_000L);
        if (later.get(Calendar.DAY_OF_YEAR) == first.get(Calendar.DAY_OF_YEAR) && later.get(Calendar.HOUR_OF_DAY) < 21) return later.getTimeInMillis();
        first.add(Calendar.DAY_OF_MONTH, 1);
        return first.getTimeInMillis();
    }

    @Override
    public boolean onStartJob(JobParameters params) {
        new Thread(() -> {
            try { daily(); } catch (Exception ignored) { /* 下次再试 */ }
            try { alerts(); } catch (Exception ignored) { /* 下次再试 */ }
            jobFinished(params, false);
            schedule(this);
        }).start();
        return true;
    }

    @Override
    public boolean onStopJob(JobParameters params) { return true; }

    /** 没登录、没权限（组员查告警）或服务器出错时返回空。 */
    private JSONObject get(String path) throws Exception {
        SharedPreferences p = prefs(this);
        String token = p.getString(TOKEN, ""), base = p.getString(MainActivity.SERVER_URL, "");
        if (!isOn(this) || token.isEmpty()) return null;
        HttpURLConnection c = (HttpURLConnection) new URL((base.isEmpty() ? MainActivity.DEFAULT_SERVER : base) + path).openConnection();
        try {
            c.setConnectTimeout(15000);
            c.setReadTimeout(20000);
            c.setInstanceFollowRedirects(false); // 登录凭据只发给已配置的服务器
            c.setRequestProperty("Authorization", "Bearer " + token);
            c.setRequestProperty("X-Client-Type", "mobile");
            int code = c.getResponseCode();
            if (code == 401) p.edit().remove(TOKEN).apply();
            if (code != 200) return null;
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buffer = new byte[8192];
            try (InputStream in = c.getInputStream()) { for (int n; (n = in.read(buffer)) > 0 && out.size() < 2_000_000; ) out.write(buffer, 0, n); }
            return new JSONObject(out.toString("UTF-8"));
        } finally {
            c.disconnect();
        }
    }

    private void daily() throws Exception {
        SharedPreferences p = prefs(this);
        JSONObject body = get("/daily-articles/today");
        JSONArray items = body == null ? null : body.optJSONArray("items");
        String day = body == null ? "" : body.optString("today");
        if (items == null || day.isEmpty() || day.equals(p.getString(LAST, ""))) return;
        for (int i = 0; i < items.length(); i++) {
            JSONObject x = items.getJSONObject(i);
            if (x.optBoolean("read")) continue;
            show(1, CHANNEL, "每日文章", "/daily/" + x.getInt("id"), "今日文章 · " + x.optString("topic"), x.optString("title"));
            p.edit().putString(LAST, day).apply();
            return;
        }
    }

    private void alerts() throws Exception {
        JSONObject body = get("/daily-articles/health");
        JSONArray items = body == null ? null : body.optJSONArray("alerts");
        if (items == null) return;
        SharedPreferences p = prefs(this);
        Map<String, String> now = new LinkedHashMap<>();
        for (int i = 0; i < items.length(); i++) {
            JSONObject x = items.getJSONObject(i);
            if ("error".equals(x.optString("level"))) now.put(x.optString("code"), x.optString("title"));
        }
        List<String> fresh = Rules.fresh(now, p.getStringSet(ALERTS, new HashSet<>()));
        if (!fresh.isEmpty()) show(2, "alert", "需要处理的告警", "/health", fresh.size() > 1 ? "有 " + fresh.size() + " 件事需要处理" : "需要处理", String.join("\n", fresh));
        p.edit().putStringSet(ALERTS, new HashSet<>(now.keySet())).apply();
    }

    private void show(int id, String channel, String name, String page, String title, String text) {
        NotificationManager m = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        Notification.Builder b;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            m.createNotificationChannel(new NotificationChannel(channel, name, NotificationManager.IMPORTANCE_DEFAULT));
            b = new Notification.Builder(this, channel);
        } else b = new Notification.Builder(this);
        Intent open = new Intent(this, MainActivity.class).putExtra("page", page).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        m.notify(id, b.setSmallIcon(R.drawable.ic_mark).setColor(getColor(R.color.brand)).setContentTitle(title).setContentText(text)
            .setStyle(new Notification.BigTextStyle().bigText(text)).setAutoCancel(true)
            .setContentIntent(PendingIntent.getActivity(this, id, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE)).build());
    }
}
