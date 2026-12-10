package com.zeqi.application.config;

import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.web.cors.CorsConfiguration;
import org.springframework.web.cors.UrlBasedCorsConfigurationSource;
import org.springframework.web.filter.CorsFilter;
import org.springframework.beans.factory.annotation.Value;

import java.util.List;

/**
 * CORS跨域配置
 */
@Configuration
public class CorsConfig {

    @Value("${zeqi.lan.enabled:false}")
    private boolean lanEnabled;

    public static final List<String> UPDATE_DEV_ORIGINS = List.of(
            "http://localhost:6866", "http://127.0.0.1:6866", "http://[::1]:6866");

    @Bean
    public CorsFilter corsFilter(ZeQiRuntimeProperties runtime) {
        UrlBasedCorsConfigurationSource source = new UrlBasedCorsConfigurationSource();
        var update = new CorsConfiguration();
        if (runtime.getResolvedRunMode() == ZeQiRuntimeProperties.RunMode.DEV) {
            update.setAllowedOrigins(UPDATE_DEV_ORIGINS);
            update.setAllowedMethods(List.of("GET", "POST"));
            update.setAllowedHeaders(List.of("Content-Type", "X-ZeQi-Request"));
        }
        source.registerCorsConfiguration("/api/system/update/**", update);

        CorsConfiguration local = new CorsConfiguration();
        var patterns = new java.util.ArrayList<String>(List.of(
                "http://localhost:[*]", "http://127.0.0.1:[*]", "http://[::1]:[*]",
                "https://localhost:[*]", "https://127.0.0.1:[*]", "https://[::1]:[*]"));
        // 局域网模式按可信网络处理：放行任意 Host/Origin（含通过域名访问的场景）
        if (lanEnabled) {
            patterns.add("http://*:[*]");
            patterns.add("https://*:[*]");
            patterns.add("http://*");
            patterns.add("https://*");
        }
        local.setAllowedOriginPatterns(patterns);
        local.setAllowedOrigins(List.of("tauri://localhost", "https://tauri.localhost"));
        local.addAllowedHeader("*");
        local.addAllowedMethod("*");
        local.setAllowCredentials(true);
        local.setMaxAge(3600L);
        source.registerCorsConfiguration("/**", local);

        return new CorsFilter(source);
    }
}
