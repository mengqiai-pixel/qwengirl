package com.qwengirl.zhixia;

import java.net.URI;
import java.net.URISyntaxException;
import java.util.Locale;

/* 纯 Java 的地址策略（不依赖 Android，方便在电脑上单测）：
 * - 默认只允许 https；http 只在「允许本地 HTTP 调试」打开且主机是回环/模拟器地址时允许
 * - WebView 只留在自己服务器域名内，外部链接交给系统浏览器，危险协议直接拦截
 */
public final class UrlPolicy {
    private UrlPolicy() {}

    public static boolean isLocalHost(String host) {
        if (host == null) return false;
        String h = host.toLowerCase(Locale.ROOT);
        if (h.startsWith("[") && h.endsWith("]")) h = h.substring(1, h.length() - 1);
        return h.equals("localhost") || h.equals("127.0.0.1") || h.equals("::1") || h.equals("10.0.2.2");
    }

    /* 校验并规范化服务器地址；不合法返回 null */
    public static String normalizeServerUrl(String raw, boolean allowHttp) {
        if (raw == null) return null;
        String s = raw.trim();
        if (s.isEmpty() || s.length() > 300) return null;
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c == ' ' || c == '\n' || c == '\r' || c == '\t') return null;
        }
        if (!s.contains("://")) s = "https://" + s;
        URI u;
        try { u = new URI(s); } catch (URISyntaxException e) { return null; }
        String scheme = u.getScheme() == null ? "" : u.getScheme().toLowerCase(Locale.ROOT);
        String host = u.getHost();
        if (host == null || host.isEmpty()) return null;
        if (u.getUserInfo() != null) return null;
        if (scheme.equals("https")) {
            // ok
        } else if (scheme.equals("http")) {
            if (!allowHttp || !isLocalHost(host)) return null;
        } else {
            return null;
        }
        int port = u.getPort();
        if (port != -1 && (port < 1 || port > 65535)) return null;
        String path = u.getRawPath() == null ? "" : u.getRawPath();
        String query = u.getRawQuery() == null ? "" : "?" + u.getRawQuery();
        return scheme + "://" + host + (port != -1 ? ":" + port : "") + path + query;
    }

    public static String hostOf(String url) {
        if (url == null) return "";
        try {
            URI u = new URI(url.trim());
            String h = u.getHost();
            return h == null ? "" : h.toLowerCase(Locale.ROOT);
        } catch (Exception e) {
            return "";
        }
    }

    public static boolean isTrustedHost(String host, String serverHost) {
        if (host == null || serverHost == null || serverHost.isEmpty()) return false;
        return host.toLowerCase(Locale.ROOT).equals(serverHost.toLowerCase(Locale.ROOT));
    }

    /* true = 不在 WebView 里加载（外部链接交给系统浏览器，危险协议直接拦截）；false = 自己域名，WebView 加载 */
    public static boolean shouldBlockInWebView(String url, String serverHost, boolean allowHttp) {
        if (url == null) return true;
        String s = url.trim();
        String lower = s.toLowerCase(Locale.ROOT);
        if (lower.startsWith("javascript:") || lower.startsWith("file:") || lower.startsWith("content:")
                || lower.startsWith("intent:") || lower.startsWith("data:") || lower.startsWith("blob:")) return true;
        URI u;
        try { u = new URI(s); } catch (Exception e) { return true; }
        String scheme = u.getScheme() == null ? "" : u.getScheme().toLowerCase(Locale.ROOT);
        String host = u.getHost();
        if (scheme.equals("https")) return !isTrustedHost(host, serverHost);
        if (scheme.equals("http")) {
            if (!allowHttp || !isLocalHost(host)) return true;
            return !isTrustedHost(host, serverHost);
        }
        return true;
    }

    /* 可以交给系统浏览器/拨号等外部应用处理的协议 */
    public static boolean isExternalScheme(String url) {
        if (url == null) return false;
        String lower = url.trim().toLowerCase(Locale.ROOT);
        return lower.startsWith("http://") || lower.startsWith("https://") || lower.startsWith("mailto:") || lower.startsWith("tel:");
    }
}
