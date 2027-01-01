package com.omniqa.learning.core

import android.content.Context
import android.content.SharedPreferences
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import androidx.core.content.edit
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** 本机的登录令牌、偏好和草稿。 */
class Store(context: Context) {
    val prefs: SharedPreferences = context.getSharedPreferences("qalearn", Context.MODE_PRIVATE)

    init {
        // 从 1.x 网页外壳升级：沿用服务器地址和提醒开关，登录要重新来一次
        val old = context.getSharedPreferences("omniqa_settings", Context.MODE_PRIVATE)
        if (old.all.isNotEmpty()) {
            prefs.edit {
                old.getString("server_url", "").filled?.let { putString("server", it) }
                if (old.getBoolean("reminder_on", false)) putBoolean("reminder", true)
            }
            old.edit { clear() }
        }
    }

    /** 令牌用系统密钥库里的密钥加密后再存；后台检查时也要能读，因此不要求解锁。 */
    var token: String?
        get() = prefs.getString("token", null)?.let { saved ->
            runCatching {
                val raw = Base64.decode(saved, Base64.NO_WRAP)
                val c = Cipher.getInstance(AES)
                c.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, raw, 0, 12))
                String(c.doFinal(raw, 12, raw.size - 12))
            }.getOrNull()
        }
        set(value) {
            val saved = value?.let {
                runCatching {
                    val c = Cipher.getInstance(AES)
                    c.init(Cipher.ENCRYPT_MODE, key())
                    Base64.encodeToString(c.iv + c.doFinal(it.toByteArray()), Base64.NO_WRAP)
                }.getOrNull() // 密钥库坏了就只在内存里保持登录，不存明文
            }
            prefs.edit { if (saved == null) remove("token") else putString("token", saved) }
        }

    private fun key(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey(ALIAS, null) as? SecretKey)?.let { return it }
        val spec = KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT).setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build()
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").apply { init(spec) }.generateKey()
    }

    inline fun <reified T> get(key: String): T? = prefs.getString(key, null)?.let { runCatching { Wire.local.decodeFromString<T>(it) }.getOrNull() }
    inline fun <reified T> set(key: String, value: T?) = prefs.edit { if (value == null) remove(key) else putString(key, Wire.local.encodeToString(value)) }

    private companion object { const val AES = "AES/GCM/NoPadding"; const val ALIAS = "qalearn-token" }
}
