package com.mss.api.messaging

import com.mss.api.common.AppProperties
import io.nats.client.Connection
import io.nats.client.JetStream
import io.nats.client.JetStreamManagement
import io.nats.client.Nats
import io.nats.client.Options
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Configuration
import java.time.Duration

@Configuration
class NatsConfig {
    @Bean(destroyMethod = "close")
    fun natsConnection(props: AppProperties): Connection {
        val builder = Options.Builder()
            .server(props.nats.url)
            .connectionName("mss-api")
            .maxReconnects(-1)
            .reconnectWait(Duration.ofSeconds(2))
        if (props.nats.user.isNotBlank()) builder.userInfo(props.nats.user, props.nats.password)
        return Nats.connect(builder.build())
    }

    @Bean
    fun jetStream(connection: Connection): JetStream = connection.jetStream()

    @Bean
    fun jetStreamManagement(connection: Connection): JetStreamManagement = connection.jetStreamManagement()
}
