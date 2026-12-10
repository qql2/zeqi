package com.zeqi.application.config;

import jakarta.servlet.FilterChain;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.test.util.ReflectionTestUtils;

import java.nio.charset.StandardCharsets;
import java.util.Base64;
import java.util.concurrent.atomic.AtomicBoolean;

import static org.junit.jupiter.api.Assertions.*;

class LanAuthFilterTest {

    private LanAuthFilter filter;

    @BeforeEach
    void setUp() {
        filter = new LanAuthFilter();
        ReflectionTestUtils.setField(filter, "lanEnabled", true);
        ReflectionTestUtils.setField(filter, "user", "zeqi");
        ReflectionTestUtils.setField(filter, "password", "secret");
        filter.validateConfig();
    }

    @AfterEach
    void tearDown() {
        LanAccessPolicy.setLanEnabled(false);
    }

    @Test
    void loopbackRequestBypassesAuth() throws Exception {
        MockHttpServletRequest req = request("127.0.0.1");
        MockHttpServletResponse res = new MockHttpServletResponse();
        AtomicBoolean passed = new AtomicBoolean();
        filter.doFilter(req, res, chain(passed));
        assertTrue(passed.get());
        assertEquals(200, res.getStatus());
    }

    @Test
    void remoteRequestWithoutCredentialsGets401() throws Exception {
        MockHttpServletRequest req = request("192.168.8.20");
        MockHttpServletResponse res = new MockHttpServletResponse();
        AtomicBoolean passed = new AtomicBoolean();
        filter.doFilter(req, res, chain(passed));
        assertFalse(passed.get());
        assertEquals(401, res.getStatus());
        assertTrue(res.getHeader(HttpHeaders.WWW_AUTHENTICATE).startsWith("Basic "));
    }

    @Test
    void remoteRequestWithValidCredentialsPasses() throws Exception {
        MockHttpServletRequest req = request("192.168.8.20");
        req.addHeader(HttpHeaders.AUTHORIZATION, basic("zeqi", "secret"));
        MockHttpServletResponse res = new MockHttpServletResponse();
        AtomicBoolean passed = new AtomicBoolean();
        filter.doFilter(req, res, chain(passed));
        assertTrue(passed.get());
    }

    @Test
    void remoteRequestWithWrongCredentialsGets401() throws Exception {
        MockHttpServletRequest req = request("192.168.8.20");
        req.addHeader(HttpHeaders.AUTHORIZATION, basic("zeqi", "wrong"));
        MockHttpServletResponse res = new MockHttpServletResponse();
        AtomicBoolean passed = new AtomicBoolean();
        filter.doFilter(req, res, chain(passed));
        assertFalse(passed.get());
        assertEquals(401, res.getStatus());
    }

    @Test
    void missingPasswordFailsStartupWhenLanEnabled() {
        LanAuthFilter broken = new LanAuthFilter();
        ReflectionTestUtils.setField(broken, "lanEnabled", true);
        ReflectionTestUtils.setField(broken, "user", "zeqi");
        ReflectionTestUtils.setField(broken, "password", "");
        assertThrows(IllegalStateException.class, broken::validateConfig);
    }

    private static MockHttpServletRequest request(String remoteAddr) {
        MockHttpServletRequest req = new MockHttpServletRequest("GET", "/api/health");
        req.setRemoteAddr(remoteAddr);
        req.setServerName("192.168.8.209");
        return req;
    }

    private static FilterChain chain(AtomicBoolean passed) {
        return (req, res) -> {
            passed.set(true);
            ((MockHttpServletResponse) res).setStatus(200);
        };
    }

    private static String basic(String user, String password) {
        String raw = user + ":" + password;
        return "Basic " + Base64.getEncoder().encodeToString(raw.getBytes(StandardCharsets.UTF_8));
    }
}
