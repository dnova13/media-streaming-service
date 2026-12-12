package com.mss.api

import org.junit.jupiter.api.Test
import org.springframework.modulith.core.ApplicationModules

/** 모듈 사이에 순환 의존이 없는지 검사 (Spring Modulith) */
class ModularityTest {
    @Test
    fun `모듈 구조 검증`() {
        ApplicationModules.of(ApiApplication::class.java).verify()
    }
}
