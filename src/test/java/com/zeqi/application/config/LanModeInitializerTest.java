package com.zeqi.application.config;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.test.util.ReflectionTestUtils;

import static org.junit.jupiter.api.Assertions.*;

class LanModeInitializerTest {

    @AfterEach
    void tearDown() {
        LanAccessPolicy.setLanEnabled(false);
    }

    @Test
    void lanModeAllowsRemoteRequest() {
        LanModeInitializer initializer = new LanModeInitializer();
        ReflectionTestUtils.setField(initializer, "lanEnabled", true);
        initializer.apply();
        assertTrue(LanAccessPolicy.isLocalOnlyRequestAllowed(request("192.168.8.20")));
    }

    @Test
    void defaultModeBlocksRemoteRequest() {
        assertFalse(LanAccessPolicy.isLocalOnlyRequestAllowed(request("192.168.8.20")));
    }

    @Test
    void loopbackRequestAlwaysAllowed() {
        assertTrue(LanAccessPolicy.isLocalOnlyRequestAllowed(request("127.0.0.1", "127.0.0.1")));
    }

    private static MockHttpServletRequest request(String remoteAddr) {
        return request(remoteAddr, "192.168.8.209");
    }

    private static MockHttpServletRequest request(String remoteAddr, String serverName) {
        MockHttpServletRequest req = new MockHttpServletRequest("GET", "/api/health");
        req.setRemoteAddr(remoteAddr);
        req.setServerName(serverName);
        return req;
    }
}
