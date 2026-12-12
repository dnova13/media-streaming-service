-- 회원
CREATE TABLE users (
    id            BIGSERIAL PRIMARY KEY,
    email         VARCHAR(255) NOT NULL UNIQUE,
    password_hash VARCHAR(100) NOT NULL,
    display_name  VARCHAR(50)  NOT NULL,
    created_at    TIMESTAMPTZ  NOT NULL DEFAULT now()
);

-- 채널 (회원당 1개)
CREATE TABLE channels (
    id               BIGSERIAL PRIMARY KEY,
    owner_id         BIGINT       NOT NULL UNIQUE REFERENCES users (id),
    handle           VARCHAR(30)  NOT NULL UNIQUE,
    name             VARCHAR(50)  NOT NULL,
    description      TEXT         NOT NULL DEFAULT '',
    stream_key       VARCHAR(64)  NOT NULL UNIQUE,
    subscriber_count BIGINT       NOT NULL DEFAULT 0,
    is_live          BOOLEAN      NOT NULL DEFAULT FALSE,
    live_title       VARCHAR(100) NOT NULL DEFAULT '',
    live_started_at  TIMESTAMPTZ,
    created_at       TIMESTAMPTZ  NOT NULL DEFAULT now()
);

CREATE TABLE subscriptions (
    id         BIGSERIAL PRIMARY KEY,
    user_id    BIGINT      NOT NULL REFERENCES users (id),
    channel_id BIGINT      NOT NULL REFERENCES channels (id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (user_id, channel_id)
);

-- 영상 (id는 무작위 11자 문자열)
CREATE TABLE videos (
    id                 VARCHAR(16)  PRIMARY KEY,
    channel_id         BIGINT       NOT NULL REFERENCES channels (id),
    owner_id           BIGINT       NOT NULL REFERENCES users (id),
    title              VARCHAR(100) NOT NULL,
    description        TEXT         NOT NULL DEFAULT '',
    tags               VARCHAR(500) NOT NULL DEFAULT '',
    visibility         VARCHAR(16)  NOT NULL,
    status             VARCHAR(20)  NOT NULL,
    duration_sec       INT,
    transcode_progress INT          NOT NULL DEFAULT 0,
    total_bytes        BIGINT,
    uploaded_bytes     BIGINT       NOT NULL DEFAULT 0,
    tus_upload_id      VARCHAR(200),
    source_key         VARCHAR(200),
    source_deleted     BOOLEAN      NOT NULL DEFAULT FALSE,
    failure_reason     TEXT,
    live_session_id    BIGINT,
    view_count         BIGINT       NOT NULL DEFAULT 0,
    created_at         TIMESTAMPTZ  NOT NULL DEFAULT now(),
    updated_at         TIMESTAMPTZ  NOT NULL DEFAULT now(),
    last_activity_at   TIMESTAMPTZ  NOT NULL DEFAULT now(),
    published_at       TIMESTAMPTZ,
    failed_at          TIMESTAMPTZ
);
CREATE INDEX idx_videos_public_latest ON videos (published_at DESC, id DESC) WHERE status = 'READY' AND visibility = 'PUBLIC';
CREATE INDEX idx_videos_channel ON videos (channel_id, created_at DESC);
CREATE INDEX idx_videos_upload_state ON videos (status, last_activity_at);

-- 댓글
CREATE TABLE comments (
    id          BIGSERIAL PRIMARY KEY,
    video_id    VARCHAR(16)  NOT NULL REFERENCES videos (id) ON DELETE CASCADE,
    user_id     BIGINT       NOT NULL REFERENCES users (id),
    author_name VARCHAR(50)  NOT NULL,
    text        VARCHAR(1000) NOT NULL,
    created_at  TIMESTAMPTZ  NOT NULL DEFAULT now()
);
CREATE INDEX idx_comments_video ON comments (video_id, id DESC);

-- 라이브 방송 세션
CREATE TABLE live_sessions (
    id               BIGSERIAL PRIMARY KEY,
    channel_id       BIGINT       NOT NULL REFERENCES channels (id),
    title            VARCHAR(100) NOT NULL,
    started_at       TIMESTAMPTZ  NOT NULL DEFAULT now(),
    ended_at         TIMESTAMPTZ,
    archive_video_id VARCHAR(16)
);
CREATE INDEX idx_live_sessions_channel ON live_sessions (channel_id, started_at DESC);

-- 채팅 기록 (chat.persist)
CREATE TABLE chat_messages (
    id         VARCHAR(64)  PRIMARY KEY,
    room       VARCHAR(80)  NOT NULL,
    user_id    VARCHAR(32)  NOT NULL,
    name       VARCHAR(50)  NOT NULL,
    text       VARCHAR(300) NOT NULL,
    ts         BIGINT       NOT NULL,
    deleted    BOOLEAN      NOT NULL DEFAULT FALSE
);
CREATE INDEX idx_chat_messages_room ON chat_messages (room, ts DESC);

-- 트랜잭셔널 아웃박스
CREATE TABLE outbox_events (
    id         UUID         PRIMARY KEY,
    subject    VARCHAR(200) NOT NULL,
    payload    TEXT         NOT NULL,
    attempts   INT          NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ  NOT NULL DEFAULT now(),
    sent_at    TIMESTAMPTZ
);
CREATE INDEX idx_outbox_unsent ON outbox_events (created_at) WHERE sent_at IS NULL;
