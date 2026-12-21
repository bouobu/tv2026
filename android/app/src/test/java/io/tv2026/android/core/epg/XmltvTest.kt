package io.tv2026.android.core.epg

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.util.zip.GZIPOutputStream

class XmltvTest {
    private val sample = """<?xml version="1.0" encoding="UTF-8"?>
<tv generator-info-name="x">
  <channel id="tf1.fr"><display-name>TF1</display-name></channel>
  <programme start="20261221200000 +0100" stop="20261221210000 +0100" channel="tf1.fr">
    <title lang="fr">Journal &amp; météo</title>
    <desc><![CDATA[Les <infos> du soir]]></desc>
  </programme>
  <programme start="20261221210000 +0100" stop="20261221223000 +0100" channel="tf1.fr"><title>Film &#233;t&#xE9;</title></programme>
  <programme start="20261221210000" channel="m6.fr"><title>Sans fin</title></programme>
  <programme start="20261221220000 -0500" stop="20261221230000 -0500" channel='m6.fr'/>
  <programme start="20261221230000 +0000" stop="20261222000000 +0000" channel="m6.fr"><title>Coupé"""

    private fun parse(input: InputStream) = Xmltv.parse(input).toList()

    @Test fun times_withAndWithoutOffset() {
        assertEquals(1_797_879_600L, Xmltv.parseTime("20261221200000 +0100"))
        assertEquals(1_797_883_200L, Xmltv.parseTime("20261221200000"))
        assertEquals(1_797_901_200L, Xmltv.parseTime("20261221200000 -0500"))
        assertNull(Xmltv.parseTime("demain"))
        assertNull(Xmltv.parseTime(null))
    }

    @Test fun programmes_entitiesCdata_selfClosing_andIncompleteOnesSkipped() {
        val got = parse(sample.byteInputStream())
        assertEquals(
            listOf(
                XmltvProgramme("tf1.fr", 1_797_879_600, 1_797_883_200, "Journal & météo", "Les <infos> du soir"),
                XmltvProgramme("tf1.fr", 1_797_883_200, 1_797_888_600, "Film été", null),
            ),
            got,
        )
    }

    @Test fun readByTinyPieces_sameResult() {
        val bytes = sample.toByteArray()
        val trickle = object : InputStream() {
            var i = 0
            override fun read(): Int = if (i < bytes.size) bytes[i++].toInt() and 0xff else -1
            override fun read(b: ByteArray, off: Int, len: Int): Int {
                if (i >= bytes.size) return -1
                b[off] = bytes[i++]; return 1
            }
        }
        assertEquals(parse(sample.byteInputStream()), parse(trickle))
    }

    @Test fun gzippedFile_isRead() {
        val out = ByteArrayOutputStream()
        GZIPOutputStream(out).use { it.write(sample.toByteArray()) }
        assertEquals(2, parse(ByteArrayInputStream(out.toByteArray())).size)
    }

    @Test fun lookalikeAttributesAndTags_notTakenForTheRealOnes() {
        val x = """<tv><programme catchup-channel="wrong" start ="20261221200000 +0000" stop= '20261221210000 +0000' channel = "right"><titles>no</titles><title lang="fr">Oui</title></programme></tv>"""
        val p = Xmltv.parse(x.byteInputStream()).single()
        assertEquals("right", p.channel)
        assertEquals("Oui", p.title)
        assertEquals(1_797_883_200L, p.start)
    }

    @Test fun anUnterminatedProgramme_doesNotSwallowTheNextOne() {
        val xml = """<tv><programme start="20261221200000 +0000" stop="20261221210000 +0000" channel="a"><title>Cassé</title>""" +
            """<programme start="20261221210000 +0000" stop="20261221220000 +0000" channel="a"><title>Journal</title></programme></tv>"""
        assertEquals(listOf("Journal"), parse(xml.byteInputStream()).map { it.title })
    }
}
