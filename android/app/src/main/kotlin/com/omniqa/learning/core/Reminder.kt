package com.omniqa.learning.core

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import com.omniqa.learning.App
import com.omniqa.learning.MainActivity
import com.omniqa.learning.R
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import java.time.Instant
import java.time.ZoneId
import java.time.temporal.ChronoUnit

/**
 * 每日文章提醒，规则与 iOS 端一致：9 点发布，9:05 起每两小时看一次，有当天没读的文章就在本机通知，每天最多一次。
 * 管理员还会收到需要处理的告警，例如某个板块快到推送时间却没有文章；同一件事只通知一次。
 * 时间由系统安排，不保证准点；被系统“强行停止”后不再检查，下次打开 App 恢复。
 */
class Reminder : JobService() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private var running: Job? = null

    override fun onStartJob(params: JobParameters): Boolean {
        running = scope.launch {
            try { check(this@Reminder, App.model(this@Reminder)) } catch (e: CancellationException) { throw e } catch (_: Exception) { /* 下次再试 */ }
            jobFinished(params, false)
            schedule(this@Reminder)
        }
        return true
    }
    override fun onStopJob(params: JobParameters): Boolean { running?.cancel(); return true }

    companion object {
        private const val JOB = 905

        private fun wanted(store: Store) = store.prefs.getBoolean("reminder", false)
        private fun allowed(c: Context) = c.getSystemService(NotificationManager::class.java).areNotificationsEnabled()
        /** 在系统设置里关掉通知后算关；重新允许就恢复，不用再开一次。 */
        fun isOn(c: Context, store: Store) = wanted(store) && allowed(c)
        /** 系统允许通知才打开。 */
        fun turnOn(c: Context, store: Store): Boolean {
            if (!allowed(c)) return false
            store.prefs.edit().putBoolean("reminder", true).apply()
            schedule(c)
            return true
        }
        fun turnOff(c: Context, store: Store) {
            store.prefs.edit().putBoolean("reminder", false).apply()
            c.getSystemService(JobScheduler::class.java).cancel(JOB)
        }

        fun schedule(c: Context) {
            val jobs = c.getSystemService(JobScheduler::class.java) ?: return
            if (!wanted(App.model(c).store)) return
            val wait = next(Instant.now()).toEpochMilli() - System.currentTimeMillis()
            jobs.schedule(JobInfo.Builder(JOB, ComponentName(c, Reminder::class.java)).setMinimumLatency(wait.coerceAtLeast(1000)).setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).setPersisted(true).build())
        }

        /** 下一次检查的时间（北京时间）：今天 9:05 之前等到 9:05，之后每两小时一次，21 点后等第二天。 */
        fun next(now: Instant): Instant {
            val zone = ZoneId.of("Asia/Shanghai")
            val here = now.atZone(zone)
            val first = here.truncatedTo(ChronoUnit.DAYS).withHour(9).withMinute(5)
            if (here.isBefore(first)) return first.toInstant()
            val later = here.plusHours(2)
            return (if (later.toLocalDate() == here.toLocalDate() && later.hour < 21) later else first.plusDays(1)).toInstant()
        }

        /** 还没有提醒过的严重告警，取出后就算提醒过；解除后又出现的会再提醒。 */
        fun fresh(store: Store, alerts: List<Health.Alert>): List<Health.Alert> {
            val known = store.get<Set<String>>("alerted") ?: emptySet()
            val (now, new) = fresh(known, alerts)
            store.set("alerted", now)
            return new
        }
        fun fresh(known: Set<String>, alerts: List<Health.Alert>): Pair<Set<String>, List<Health.Alert>> {
            val now = alerts.filter { it.isError }
            return now.map { it.key }.toSet() to now.filter { it.key !in known }
        }
        fun forget(store: Store) = store.prefs.edit().remove("alerted").apply()

        @Serializable private data class Today(val today: String? = null, val items: List<DailyCard> = emptyList())

        suspend fun check(c: Context, model: AppModel) {
            val store = model.store
            if (!isOn(c, store) || model.api.token == null) return
            val daily = attempt { model.api.get<Today>("/daily-articles/today") }
            val x = daily?.items?.firstOrNull { !it.read }
            if (x != null && daily.today != null && store.prefs.getString("notified", null) != daily.today) {
                show(c, 1, "daily", "每日文章", "今日文章 · ${x.topic}", x.title, Intent().putExtra("daily", x.id))
                store.prefs.edit().putString("notified", daily.today).apply()
            }
            // 组员没有权限，取不到就跳过
            val xs = fresh(store, attempt { model.api.get<Health>("/daily-articles/health") }?.alerts ?: return)
            if (xs.isNotEmpty()) show(c, 2, "alert", "需要处理的告警", if (xs.size > 1) "有 ${xs.size} 件事需要处理" else "需要处理", xs.joinToString("\n") { it.title }, Intent().putExtra("health", true))
        }

        private fun show(c: Context, id: Int, channel: String, name: String, title: String, text: String, open: Intent) {
            val m = c.getSystemService(NotificationManager::class.java)
            m.createNotificationChannel(NotificationChannel(channel, name, NotificationManager.IMPORTANCE_DEFAULT))
            open.setClass(c, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
            m.notify(id, Notification.Builder(c, channel).setSmallIcon(R.drawable.ic_mark).setColor(c.getColor(R.color.brand)).setContentTitle(title).setContentText(text).setStyle(Notification.BigTextStyle().bigText(text)).setAutoCancel(true)
                .setContentIntent(PendingIntent.getActivity(c, id, open, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)).build())
        }
    }
}
