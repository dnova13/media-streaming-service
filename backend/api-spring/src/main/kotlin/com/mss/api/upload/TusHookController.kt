package com.mss.api.upload

import org.springframework.web.bind.annotation.PostMapping
import org.springframework.web.bind.annotation.RequestBody
import org.springframework.web.bind.annotation.RestController

/** tusd → api 내부 훅 (Nginx에서 /internal 은 외부에 노출하지 않음) */
@RestController
class TusHookController(private val service: TusHookService) {
    @PostMapping("/internal/tus-hooks")
    fun hook(@RequestBody req: HookRequest): HookResponse = service.handle(req)
}
