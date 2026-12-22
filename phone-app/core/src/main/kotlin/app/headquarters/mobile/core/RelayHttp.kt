package app.headquarters.mobile.core

import javax.net.ssl.X509TrustManager

/**
 * The only use of OkHttp.
 *
 * @param trust only for tests with their own certificate authority; null uses the system's authorities
 * @param timeoutMillis how long one request may take in total; only tests use another value
 */
internal class RelayHttp(private val trust: X509TrustManager? = null, val timeoutMillis: Long = 10_000)
