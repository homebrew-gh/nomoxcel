package io.nomoxcel.utxo.data.server

import com.google.zxing.BarcodeFormat
import com.google.zxing.BinaryBitmap
import com.google.zxing.DecodeHintType
import com.google.zxing.LuminanceSource
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.ReaderException
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.qrcode.QRCodeReader

/** Finds a QR code in a camera picture, on this phone. The picture isn't kept or sent anywhere. */
object QrReader {
    private val hints = mapOf(DecodeHintType.TRY_HARDER to true, DecodeHintType.POSSIBLE_FORMATS to listOf(BarcodeFormat.QR_CODE))

    /** [luma] is the picture's brightness, [rowStride] bytes to a line. Null when there is no code in it. */
    fun read(luma: ByteArray, rowStride: Int, width: Int, height: Int): String? {
        val picture = PlanarYUVLuminanceSource(luma, rowStride, height, 0, 0, width, height, false)
        // A dark theme can show the code light on dark.
        return decode(picture) ?: decode(picture.invert())
    }

    private fun decode(picture: LuminanceSource): String? = try {
        QRCodeReader().decode(BinaryBitmap(HybridBinarizer(picture)), hints).text
    } catch (_: ReaderException) {
        null
    }
}
