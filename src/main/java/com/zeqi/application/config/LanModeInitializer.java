package com.zeqi.application.config;

import jakarta.annotation.PostConstruct;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * 局域网模式开关初始化。
 *
 * <p>仅设置 {@link LanAccessPolicy} 的静态标志：开启后本机限定接口允许局域网访问。
 * 不做任何认证——局域网内按可信网络处理。
 */
@Component
public class LanModeInitializer {

    @Value("${zeqi.lan.enabled:false}")
    private boolean lanEnabled;

    @PostConstruct
    void apply() {
        LanAccessPolicy.setLanEnabled(lanEnabled);
    }
}
