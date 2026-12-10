package com.zeqi.application.config;

import com.zeqi.application.controller.SystemLifecycleController;
import jakarta.annotation.PostConstruct;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Base64;

/**
 * 局域网访问口令认证（HTTP Basic）。
 *
 * <p>仅当 {@code zeqi.lan.enabled=true} 时生效；本机回环访问始终免认证，保持原有体验。
 * 远程请求须带正确的 Basic 凭据，否则返回 401 并提示浏览器弹窗。
 * 密码通过 {@code ZEQI_LAN_PASSWORD} 注入，不落盘、不写日志。
 */
@Slf4j
@Component
@Order(Ordered.HIGHEST_PRECEDENCE)
public class LanAuthFilter extends OncePerRequestFilter {

    @Value("${zeqi.lan.enabled:false}")
    private boolean lanEnabled;

    @Value("${zeqi.lan.user:zeqi}")
    private String user;

    @Value("${zeqi.lan.password:}")
    private String password;

    @PostConstruct
    void validateConfig() {
        if (lanEnabled && (password == null || password.isBlank())) {
            throw new IllegalStateException(
                    "已开启局域网访问（ZEQI_LAN_ENABLED=true）但未设置 ZEQI_LAN_PASSWORD，拒绝启动以避免无认证暴露本地数据");
        }
        LanAccessPolicy.setLanEnabled(lanEnabled);
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
            throws ServletException, IOException {
        if (!lanEnabled || SystemLifecycleController.isLoopbackAddress(request.getRemoteAddr())) {
            chain.doFilter(request, response);
            return;
        }

        String[] credentials = parseBasic(request.getHeader(HttpHeaders.AUTHORIZATION));
        if (credentials != null
                && constantTimeEquals(credentials[0], user)
                && constantTimeEquals(credentials[1], password)) {
            chain.doFilter(request, response);
            return;
        }

        response.setHeader(HttpHeaders.WWW_AUTHENTICATE, "Basic realm=\"ZeQi LAN\", charset=\"UTF-8\"");
        response.setStatus(HttpServletResponse.SC_UNAUTHORIZED);
        response.setContentType(MediaType.TEXT_PLAIN_VALUE + ";charset=UTF-8");
        response.getWriter().write("需要局域网访问口令");
    }

    private static String[] parseBasic(String header) {
        if (header == null || !header.regionMatches(true, 0, "Basic ", 0, 6)) {
            return null;
        }
        try {
            String decoded = new String(Base64.getDecoder().decode(header.substring(6).trim()), StandardCharsets.UTF_8);
            int colon = decoded.indexOf(':');
            if (colon < 0) {
                return null;
            }
            return new String[]{decoded.substring(0, colon), decoded.substring(colon + 1)};
        } catch (IllegalArgumentException e) {
            return null;
        }
    }

    private static boolean constantTimeEquals(String a, String b) {
        if (a == null || b == null) {
            return false;
        }
        return MessageDigest.isEqual(a.getBytes(StandardCharsets.UTF_8), b.getBytes(StandardCharsets.UTF_8));
    }
}
