package com.qwengirl.zhixia;

public class UrlPolicyTest {
    private static int pass = 0;
    private static int fail = 0;

    private static void check(String name, boolean ok) {
        if (ok) { pass++; } else { fail++; System.out.println("FAIL: " + name); }
    }

    private static void eq(String name, Object got, Object want) {
        boolean ok = got == null ? want == null : got.equals(want);
        if (ok) { pass++; } else { fail++; System.out.println("FAIL: " + name + " got=" + got + " want=" + want); }
    }

    public static void main(String[] args) {
        check("local localhost", UrlPolicy.isLocalHost("localhost"));
        check("local 127.0.0.1", UrlPolicy.isLocalHost("127.0.0.1"));
        check("local 10.0.2.2", UrlPolicy.isLocalHost("10.0.2.2"));
        check("local ::1", UrlPolicy.isLocalHost("::1"));
        check("not local example.com", !UrlPolicy.isLocalHost("example.com"));
        check("not local 192.168.1.5", !UrlPolicy.isLocalHost("192.168.1.5"));
        check("not local null", !UrlPolicy.isLocalHost(null));

        eq("https ok", UrlPolicy.normalizeServerUrl("https://t.example.com", false), "https://t.example.com");
        eq("https trim", UrlPolicy.normalizeServerUrl("  https://t.example.com/  ", false), "https://t.example.com/");
        eq("https port+path", UrlPolicy.normalizeServerUrl("https://t.example.com:8443/app?x=1", false), "https://t.example.com:8443/app?x=1");
        eq("no scheme -> https", UrlPolicy.normalizeServerUrl("t.example.com", false), "https://t.example.com");
        eq("http rejected by default", UrlPolicy.normalizeServerUrl("http://t.example.com", false), null);
        eq("http local rejected by default", UrlPolicy.normalizeServerUrl("http://127.0.0.1:3456", false), null);
        eq("http local allowed when toggle on", UrlPolicy.normalizeServerUrl("http://127.0.0.1:3456", true), "http://127.0.0.1:3456");
        eq("http localhost allowed when toggle on", UrlPolicy.normalizeServerUrl("http://localhost:3456", true), "http://localhost:3456");
        eq("http 10.0.2.2 allowed when toggle on", UrlPolicy.normalizeServerUrl("http://10.0.2.2:3456", true), "http://10.0.2.2:3456");
        eq("http lan rejected even when toggle on", UrlPolicy.normalizeServerUrl("http://192.168.1.5:3456", true), null);
        eq("http public rejected even when toggle on", UrlPolicy.normalizeServerUrl("http://t.example.com", true), null);
        eq("javascript rejected", UrlPolicy.normalizeServerUrl("javascript:alert(1)", false), null);
        eq("file rejected", UrlPolicy.normalizeServerUrl("file:///etc/passwd", false), null);
        eq("intent rejected", UrlPolicy.normalizeServerUrl("intent://x", false), null);
        eq("userinfo rejected", UrlPolicy.normalizeServerUrl("https://user:pass@t.example.com", false), null);
        eq("space rejected", UrlPolicy.normalizeServerUrl("https://t.example.com/a b", false), null);
        eq("empty rejected", UrlPolicy.normalizeServerUrl("   ", false), null);
        eq("null rejected", UrlPolicy.normalizeServerUrl(null, false), null);
        eq("bad port rejected", UrlPolicy.normalizeServerUrl("https://t.example.com:99999", false), null);
        eq("no host rejected", UrlPolicy.normalizeServerUrl("https://", false), null);

        eq("hostOf https", UrlPolicy.hostOf("https://T.Example.com/x"), "t.example.com");
        eq("hostOf bad", UrlPolicy.hostOf("not a url"), "");
        eq("hostOf null", UrlPolicy.hostOf(null), "");

        check("trusted same host", UrlPolicy.isTrustedHost("t.example.com", "t.example.com"));
        check("trusted case", UrlPolicy.isTrustedHost("T.EXAMPLE.COM", "t.example.com"));
        check("untrusted other host", !UrlPolicy.isTrustedHost("evil.com", "t.example.com"));
        check("untrusted empty server", !UrlPolicy.isTrustedHost("t.example.com", ""));

        String host = "t.example.com";
        check("own https loads in webview", !UrlPolicy.shouldBlockInWebView("https://t.example.com/chat", host, false));
        check("external https blocked", UrlPolicy.shouldBlockInWebView("https://evil.com/", host, false));
        check("own http blocked by default", UrlPolicy.shouldBlockInWebView("http://t.example.com/", host, false));
        check("own http local allowed when toggle on", !UrlPolicy.shouldBlockInWebView("http://127.0.0.1:3456/", "127.0.0.1", true));
        check("own http local blocked when toggle off", UrlPolicy.shouldBlockInWebView("http://127.0.0.1:3456/", "127.0.0.1", false));
        check("javascript blocked", UrlPolicy.shouldBlockInWebView("javascript:alert(1)", host, false));
        check("file blocked", UrlPolicy.shouldBlockInWebView("file:///sdcard/a", host, false));
        check("content blocked", UrlPolicy.shouldBlockInWebView("content://x/y", host, false));
        check("intent blocked", UrlPolicy.shouldBlockInWebView("intent://scan", host, false));
        check("data blocked", UrlPolicy.shouldBlockInWebView("data:text/html,hi", host, false));
        check("mailto blocked in webview", UrlPolicy.shouldBlockInWebView("mailto:a@b.com", host, false));
        check("null blocked", UrlPolicy.shouldBlockInWebView(null, host, false));

        check("external https scheme", UrlPolicy.isExternalScheme("https://evil.com"));
        check("external http scheme", UrlPolicy.isExternalScheme("http://evil.com"));
        check("external mailto", UrlPolicy.isExternalScheme("mailto:a@b.com"));
        check("external tel", UrlPolicy.isExternalScheme("tel:10086"));
        check("not external javascript", !UrlPolicy.isExternalScheme("javascript:alert(1)"));
        check("not external file", !UrlPolicy.isExternalScheme("file:///x"));
        check("not external intent", !UrlPolicy.isExternalScheme("intent://x"));

        System.out.println("UrlPolicyTest: " + pass + " passed, " + fail + " failed");
        if (fail > 0) System.exit(1);
    }
}
