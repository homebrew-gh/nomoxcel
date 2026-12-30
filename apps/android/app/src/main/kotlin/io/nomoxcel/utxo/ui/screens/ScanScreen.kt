package io.nomoxcel.utxo.ui.screens

import androidx.activity.compose.BackHandler
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import io.nomoxcel.utxo.data.server.QrReader
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/** The camera, until it sees a QR code. [onFailed] is for a phone whose camera can't be used. */
@Composable
fun ScanScreen(onCode: (String) -> Unit, onFailed: () -> Unit, onType: () -> Unit, onBack: () -> Unit) {
    val context = LocalContext.current
    val owner = LocalLifecycleOwner.current
    val found by rememberUpdatedState(onCode)
    val failed by rememberUpdatedState(onFailed)
    val view = remember { PreviewView(context).apply { implementationMode = PreviewView.ImplementationMode.COMPATIBLE } }

    BackHandler(onBack = onBack)
    DisposableEffect(owner) {
        val main = ContextCompat.getMainExecutor(context)
        val reading = Executors.newSingleThreadExecutor()
        val done = AtomicBoolean(false)
        val starting = ProcessCameraProvider.getInstance(context)
        var camera: ProcessCameraProvider? = null
        starting.addListener({
            if (done.get()) return@addListener
            try {
                val provider = starting.get()
                camera = provider
                val preview = Preview.Builder().build().also { it.surfaceProvider = view.surfaceProvider }
                val pictures = ImageAnalysis.Builder().setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST).build()
                pictures.setAnalyzer(reading) { picture ->
                    val code = picture.use(::readCode)
                    if (code != null && done.compareAndSet(false, true)) main.execute { found(code) }
                }
                val lens = if (provider.hasCamera(CameraSelector.DEFAULT_BACK_CAMERA)) CameraSelector.DEFAULT_BACK_CAMERA else CameraSelector.DEFAULT_FRONT_CAMERA
                provider.bindToLifecycle(owner, lens, preview, pictures)
            } catch (_: Exception) {
                if (done.compareAndSet(false, true)) failed()
            }
        }, main)
        onDispose {
            done.set(true)
            camera?.unbindAll()
            reading.shutdown()
        }
    }

    Column(Modifier.fillMaxSize().systemBarsPadding().padding(24.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
        Text("Scan NoMoXcel's address", style = MaterialTheme.typography.headlineSmall, color = MaterialTheme.colorScheme.primary)
        Text("In StartOS, open NoMoXcel, choose Interfaces and click QR next to the address.", style = MaterialTheme.typography.bodyLarge)
        AndroidView({ view }, Modifier.fillMaxWidth().weight(1f).clip(RoundedCornerShape(16.dp)))
        OutlinedButton(onClick = onType, modifier = Modifier.fillMaxWidth()) { Text("Type the address instead") }
        OutlinedButton(onClick = onBack, modifier = Modifier.fillMaxWidth()) { Text("Cancel") }
    }
}

/** The first plane of a camera picture is its brightness, which is all a QR code needs. */
private fun readCode(picture: ImageProxy): String? {
    val plane = picture.planes[0]
    val bytes = ByteArray(plane.buffer.remaining()).also { plane.buffer.get(it) }
    // The last line can be shorter than the others.
    val full = plane.rowStride * picture.height
    return QrReader.read(if (bytes.size < full) bytes.copyOf(full) else bytes, plane.rowStride, picture.width, picture.height)
}
