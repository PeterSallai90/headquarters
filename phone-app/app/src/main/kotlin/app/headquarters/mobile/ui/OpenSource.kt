package app.headquarters.mobile.ui

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.widget.Toast
import app.headquarters.mobile.core.exam.SourceLink

/**
 * The only place that starts the browser. It takes a [SourceLink], so only an https link to an
 * official site of the exam content reaches it, never a text from a message.
 */
fun openSource(context: Context, link: SourceLink) {
    val intent = Intent(Intent.ACTION_VIEW, Uri.parse(link.value)).addCategory(Intent.CATEGORY_BROWSABLE)
    try {
        context.startActivity(intent)
    } catch (_: ActivityNotFoundException) {
        Toast.makeText(context, "No browser found.", Toast.LENGTH_LONG).show()
    }
}
