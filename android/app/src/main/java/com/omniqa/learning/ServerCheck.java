package com.omniqa.learning;

import android.webkit.WebViewClient;

import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.SocketTimeoutException;
import java.net.URI;
import java.net.URL;
import java.net.UnknownHostException;
import java.util.Locale;

import javax.net.ssl.SSLException;

/** 服务器地址的整理与连接测试。 */
final class ServerCheck {
    private ServerCheck() {}

    /** 补上协议、去掉多余路径；不是网址时返回 null。规则与 iOS 端一致：域名用 https，IP 用 http。 */
    static String normalize(String raw) {
        String s = raw == null ? "" : raw.trim();
        if (s.isEmpty()) return null;
        if (!s.contains("://")) {
            String host = s.split("[:/]", 2)[0];
            s = (host.equalsIgnoreCase("localhost") || host.matches("[0-9.]+") ? "http://" : "https://") + s;
        }
        try {
            URI u = new URI(s);
            String scheme = u.getScheme().toLowerCase(Locale.ROOT);
            if (!scheme.equals("http") && !scheme.equals("https") || u.getHost() == null) return null;
            return scheme + "://" + u.getHost().toLowerCase(Locale.ROOT) + (u.getPort() < 0 ? "" : ":" + u.getPort());
        } catch (Exception error) {
            return null;
        }
    }

    /** 连得上且确实是测试管理平台时返回 null，否则返回给用户看的原因。在后台线程调用。 */
    static String test(String base) {
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(base + "/mobile").openConnection();
            c.setConnectTimeout(8000);
            c.setReadTimeout(12000);
            c.setInstanceFollowRedirects(false);
            int code = c.getResponseCode();
            if (code >= 300 && code < 400) return "这个地址会跳转到别处，请填写最终的服务器地址";
            if (code != 200) return httpText(code);
            byte[] buffer = new byte[4096];
            StringBuilder text = new StringBuilder();
            try (InputStream in = c.getInputStream()) {
                for (int n; text.length() < 200000 && (n = in.read(buffer)) > 0; ) text.append(new String(buffer, 0, n, "ISO-8859-1"));
            }
            return text.indexOf("/static/mobile.js") >= 0 ? null : "能连上，但这不是测试管理平台的地址";
        } catch (UnknownHostException error) {
            return "找不到这个地址，请检查有没有写错";
        } catch (SocketTimeoutException error) {
            return "连接超时。内网地址只有在公司网络里才能访问";
        } catch (SSLException error) {
            return "安全连接失败。内网地址请以 http:// 开头";
        } catch (Exception error) {
            return "连接不上，请检查地址、端口和手机网络";
        } finally {
            if (c != null) c.disconnect();
        }
    }

    static String httpText(int code) {
        return code == 404 ? "能连上，但这个地址没有学习页面" : "服务器暂时不可用（" + code + "），请稍后重试";
    }

    static String explain(int code) {
        switch (code) {
            case WebViewClient.ERROR_HOST_LOOKUP: return "找不到服务器，请检查手机网络或地址";
            case WebViewClient.ERROR_TIMEOUT: return "连接超时，请检查手机网络";
            case WebViewClient.ERROR_FAILED_SSL_HANDSHAKE: return "安全连接失败。内网地址请以 http:// 开头";
            default: return "连接不上，请检查手机网络或服务器地址";
        }
    }
}
