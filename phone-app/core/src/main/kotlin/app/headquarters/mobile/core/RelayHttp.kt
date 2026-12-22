package app.headquarters.mobile.core

import javax.net.ssl.X509TrustManager

/**
 * The only use of OkHttp.
 *
 * @param trust only for tests with their own certificate authority; null uses the system's authorities
 */
internal class RelayHttp(private val trust: X509TrustManager? = null)
