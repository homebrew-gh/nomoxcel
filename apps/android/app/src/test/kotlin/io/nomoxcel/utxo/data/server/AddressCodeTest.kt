package io.nomoxcel.utxo.data.server

import com.google.zxing.BarcodeFormat
import com.google.zxing.qrcode.QRCodeWriter
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** From a camera picture to an address, and what is turned away. */
class AddressCodeTest {
    private fun address(code: String) = (AddressCode.read(code) as? AddressCode.Address)?.url?.toString()

    @Test fun `an address keeps its host and port and nothing else`() {
        assertEquals("https://box.local:49443/", address("https://box.local:49443"))
        assertEquals("https://10.59.0.2:49443/", address(" https://someone:secret@10.59.0.2:49443/app/home?x=1#token=abc\n"))
        assertEquals("https://coins.example.com/", address("HTTPS://coins.example.com/"))
        assertEquals("the same as typing it", ServerHttp.parseAddress("box.local:49443").toString(), address("https://box.local:49443/"))
    }

    @Test fun `anything else is not an address`() {
        for (code in listOf("", "box.local:49443", "http://box.local:8080", "https://", "ftp://box.local", "WIFI:S:home;P:pass;;", "https://a.example.com https://b.example.com", "https://a.example.com\nhttps://b.example.com", "https://a.example.com/" + "x".repeat(3000)))
            assertEquals(code.take(40), AddressCode.Other, AddressCode.read(code))
    }

    @Test fun `WireGuard's code is known for what it is, and nothing of it is kept`() {
        val code = "[Interface]\nPrivateKey = not-a-real-key\nAddress = 10.59.0.3/24\n\n[Peer]\nEndpoint = https://box.example.com\n"
        for (c in listOf(code, "\n $code", "\uFEFF$code", code.lowercase())) assertEquals(AddressCode.WireGuard, AddressCode.read(c))
        assertEquals("WireGuard", AddressCode.read(code).toString())
    }

    /** A camera picture of a code, brightness only, with lines longer than the picture is wide. */
    private fun picture(text: String, ink: Int, paper: Int, width: Int = 640, height: Int = 480, stride: Int = 672): ByteArray {
        val code = QRCodeWriter().encode(text, BarcodeFormat.QR_CODE, 300, 300)
        return ByteArray(stride * height) { paper.toByte() }.also { p -> for (y in 0 until 300) for (x in 0 until 300) if (code[x, y]) p[(y + 90) * stride + x + 170] = ink.toByte() }
    }

    @Test fun `a code is read from a picture, dark on light or light on dark`() {
        val text = "https://box.local:49443"
        assertEquals(text, QrReader.read(picture(text, ink = 20, paper = 230), 672, 640, 480))
        assertEquals(text, QrReader.read(picture(text, ink = 230, paper = 20), 672, 640, 480))
        assertNull(QrReader.read(ByteArray(672 * 480) { 128.toByte() }, 672, 640, 480))
    }
}
