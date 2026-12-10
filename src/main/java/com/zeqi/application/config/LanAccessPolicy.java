package com.zeqi.application.config;

import com.zeqi.application.controller.SystemLifecycleController;
import jakarta.servlet.http.HttpServletRequest;

/**
 * 本机限定接口的访问策略（静态开关，由 {@link LanAuthFilter} 启动时注入）。
 *
 * <p>默认行为与上游一致：仅回环地址 + 回环 Host 可访问。
 * 当 {@code zeqi.lan.enabled=true} 时，远程请求已由 {@link LanAuthFilter} 完成口令认证，
 * 此处放行；停机、更新等运维接口不经过本策略，始终保持仅本机访问。
 *
 * <p>采用静态开关而非构造器注入，避免改变既有 Controller 的构造签名（大量单测直接 new）。
 */
public final class LanAccessPolicy {

    private static volatile boolean lanEnabled = false;

    private LanAccessPolicy() {
    }

    public static void setLanEnabled(boolean enabled) {
        lanEnabled = enabled;
    }

    public static boolean isLocalOnlyRequestAllowed(HttpServletRequest request) {
        if (lanEnabled) {
            return true;
        }
        String host = request.getServerName();
        boolean localHost = "localhost".equalsIgnoreCase(host) || "127.0.0.1".equals(host)
                || "::1".equals(host) || "[::1]".equals(host);
        return localHost && SystemLifecycleController.isLoopbackAddress(request.getRemoteAddr());
    }
}
