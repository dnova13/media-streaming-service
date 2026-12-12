package com.mss.api.auth

import jakarta.persistence.Entity
import jakarta.persistence.GeneratedValue
import jakarta.persistence.GenerationType
import jakarta.persistence.Id
import jakarta.persistence.Table
import org.springframework.data.jpa.repository.JpaRepository
import java.time.Instant

@Entity
@Table(name = "users")
class User(
    @Id @GeneratedValue(strategy = GenerationType.IDENTITY)
    var id: Long? = null,
    var email: String,
    var passwordHash: String,
    var displayName: String,
    var createdAt: Instant = Instant.now(),
)

interface UserRepository : JpaRepository<User, Long> {
    fun findByEmail(email: String): User?
    fun existsByEmail(email: String): Boolean
}

/** 회원가입 직후 발행. channel 모듈이 같은 트랜잭션에서 채널을 만든다. */
data class UserRegisteredEvent(val userId: Long, val handle: String, val displayName: String)
