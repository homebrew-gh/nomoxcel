package io.nomoxcel.utxo.data

import android.content.Context

private const val PREFS_NAME = "nomoxcel_app"
private const val KEY_THEME = "theme_mode"

/** Persists theme choice: "light", "dark", or "system". */
fun getThemeMode(context: Context): String {
    return context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        .getString(KEY_THEME, "system") ?: "system"
}

fun setThemeMode(context: Context, mode: String) {
    context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        .edit()
        .putString(KEY_THEME, mode)
        .apply()
}
